import fs from 'node:fs'
import path from 'node:path'
import { Hono } from 'hono'
import type { Context } from 'hono'
import { serveStatic } from '@hono/node-server/serve-static'
import type { Db } from './db.js'
import type { AppConfig } from './config.js'
import { AppError, badRequest, notFound } from './errors.js'
import { validateDocument } from './validate.js'
import { validateFieldConfig, FieldConfigError } from './fields.js'
import { serializeDocument, etagOf } from './serialize.js'
import { writeExport } from './exportFiles.js'
import { purgeFiles } from './purge.js'
import { fileUrls } from './urls.js'
import { preflightRelease, wrapGithub, type PreflightCheck } from './preflight.js'
import {
  createJob,
  failJob,
  finishJob,
  getJob,
  recallFromJob,
  recallPreflight,
  rememberPreflight,
  stableHash,
} from './jobs.js'
import { reconcileExports, verifyAllExports } from './reconcile.js'
import { logger } from './logger.js'
import {
  FailureLimiter,
  clearSessionCookie,
  createSession,
  deleteAllSessions,
  deleteSession,
  extractBearer,
  findSession,
  findUser,
  readCookie,
  sessionCookie,
  tokenMatches,
  updateUser,
  verifyStoredPassword,
} from './auth.js'
import {
  createApp as createAppRecord,
  createType,
  deleteType,
  getApp,
  getType,
  updateApp,
  listApps,
  listTypes,
  updateType,
} from './repos/apps.js'
import {
  deleteDraft,
  getDocument,
  getDraft,
  getRevision,
  listDocuments,
  listRevisions,
  publishDocument,
  saveDraft,
} from './repos/content.js'
import { listAudit, writeAudit } from './repos/audit.js'
import { contentStats, recordFetch } from './repos/stats.js'
import { listReleaseChecks, runAllReleaseChecks, runReleaseCheck } from './releaseCheck.js'
import { DEFAULT_APP_ID } from './seedTypes.js'
import type { PreflightReport } from './types.js'

export interface AppDeps {
  db: Db
  config: AppConfig
}

const CACHE_CONTROL = 'public, max-age=60, stale-while-revalidate=300'

function clientIp(header: string | undefined): string {
  return header?.split(',')[0]?.trim() || 'unknown'
}

export function createApp({ db, config }: AppDeps): Hono {
  const app = new Hono()
  const limiter = new FailureLimiter()

  // 审计里的操作者：Token 调用记为 token，页面操作记真实用户名。
  function actorOf(c: Context): string {
    if (config.adminToken && tokenMatches(extractBearer(c.req.header('Authorization')), config.adminToken)) {
      return 'token'
    }
    const session = findSession(db, readCookie(c.req.header('cookie'), 'sid'))
    return session?.username ?? 'admin'
  }

  function exportType(appId: string, type: string, body: unknown) {
    try {
      writeExport(config.exportDir, type, serializeDocument(body), appId)
      return { status: 'ok' as const }
    } catch (error) {
      return { status: 'failed' as const, message: error instanceof Error ? error.message : String(error) }
    }
  }

  // package_info 常常不带下载地址，用同版本的 latest 补齐，预检才有意义。
  function withReleaseFallback(appId: string, type: string, body: any): any {
    if (type !== 'package_info') return body
    if (body?.download_url || body?.downloadUrl) return body

    const latest = getDocument(db, appId, 'latest')
    const latestBody = latest?.body as any
    if (!latestBody?.download_url) return body
    if (String(latestBody.version ?? '') !== String(body?.version ?? '')) return body

    return {
      ...body,
      download_url: latestBody.download_url,
      file_size: body?.file_size ?? latestBody.file_size,
      sha256: body?.sha256 ?? latestBody.sha256,
    }
  }

  function resolveType(appId: string, type: string) {
    if (!getApp(db, appId)) throw notFound(`应用不存在：${appId}`)
    const def = getType(db, appId, type)
    if (!def) throw notFound(`未知内容类型：${type}`)
    return def
  }

  app.onError((error, c) => {
    if (error instanceof AppError) {
      return c.json(
        { ok: false, error: { code: error.code, message: error.message, details: error.details ?? null } },
        error.status as never,
      )
    }
    if (error instanceof FieldConfigError) {
      return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: error.message } }, 400)
    }
    logger.error('请求处理失败', { path: c.req.path, method: c.req.method, error: error instanceof Error ? error.message : String(error) })
    return c.json({ ok: false, error: { code: 'INTERNAL', message: '服务内部错误' } }, 500)
  })

  // ── 公开读接口 ──────────────────────────────
  function readContent(c: Context, appId: string, file: string) {
    if (!file.endsWith('.json')) throw notFound('只提供 .json 文件')
    const type = file.slice(0, -'.json'.length)
    const document = getDocument(db, appId, type)
    if (!document) throw notFound(`尚未发布：${type}`)

    const text = serializeDocument(document.body)
    const etag = etagOf(text)
    if (c.req.header('If-None-Match') === etag) {
      recordFetch(db, appId, type, true)
      return c.body(null, 304, { ETag: etag, 'Cache-Control': CACHE_CONTROL })
    }

    recordFetch(db, appId, type, false)
    return c.body(text, 200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': CACHE_CONTROL,
      ETag: etag,
      'Last-Modified': new Date(document.updatedAt).toUTCString(),
    })
  }

  app.get('/content/:app/:file', (c) => readContent(c, c.req.param('app'), c.req.param('file')))
  app.get('/content/:file', (c) => readContent(c, DEFAULT_APP_ID, c.req.param('file')))

  app.get('/api/v1/session', (c) => {
    const session = findSession(db, readCookie(c.req.header('cookie'), 'sid'))
    return c.json({
      ok: true,
      data: { authenticated: Boolean(session), username: session?.username ?? null },
    })
  })

  app.post('/api/v1/login', async (c) => {
    const ip = clientIp(c.req.header('x-forwarded-for'))
    if (limiter.isBlocked(ip)) throw new AppError('RATE_LIMITED', 429, '尝试次数过多，请稍后再试')
    if (!config.adminPassword) {
      throw new AppError('FORBIDDEN', 403, '未配置 ADMIN_PASSWORD，无法使用密码登录')
    }

    const payload = await readJson(c.req.raw)
    const username = String(payload.username ?? '').trim()
    const password = String(payload.password ?? '')

    const user = findUser(db, username)
    if (!user || !verifyStoredPassword(password, user.passwordHash)) {
      limiter.fail(ip)
      throw new AppError('UNAUTHORIZED', 401, '用户名或密码错误')
    }

    limiter.succeed(ip)
    const session = createSession(db, {
      username: user.username,
      ip,
      ua: c.req.header('user-agent') ?? null,
    })
    c.header('Set-Cookie', sessionCookie(session.token, config.cookieSecure))
    return c.json({ ok: true, data: { username: user.username, expiresAt: session.expiresAt } })
  })

  app.post('/api/v1/logout', (c) => {
    deleteSession(db, readCookie(c.req.header('cookie'), 'sid'))
    c.header('Set-Cookie', clearSessionCookie(config.cookieSecure))
    return c.json({ ok: true, data: { loggedOut: true } })
  })

  app.get('/api/v1/health', (c) => {
    let dbStatus = 'ok'
    try {
      db.prepare('SELECT 1').get()
    } catch {
      dbStatus = 'error'
    }

    let exportStatus = 'ok'
    try {
      fs.mkdirSync(config.exportDir, { recursive: true })
      fs.accessSync(config.exportDir, fs.constants.W_OK)
    } catch {
      exportStatus = 'error'
    }

    return c.json({
      ok: true,
      data: {
        db: dbStatus,
        exportDir: exportStatus,
        adminTokenConfigured: config.adminToken.length > 0,
        passwordConfigured: config.adminPassword.length > 0,
        esaConfigured: Boolean(config.esa.siteId && config.esa.accessKeyId && config.esa.accessKeySecret),
        preflight: config.preflight,
      },
    })
  })

  // ── 鉴权 ────────────────────────────────────
  app.use('/api/v1/*', async (c, next) => {
    const ip = clientIp(c.req.header('x-forwarded-for'))

    if (limiter.isBlocked(ip)) throw new AppError('RATE_LIMITED', 429, '尝试次数过多，请稍后再试')

    const bearer = extractBearer(c.req.header('Authorization'))
    if (config.adminToken && tokenMatches(bearer, config.adminToken)) {
      limiter.succeed(ip)
      await next()
      return
    }

    const session = findSession(db, readCookie(c.req.header('cookie'), 'sid'))
    if (!session) {
      throw new AppError('UNAUTHORIZED', 401, '未登录或登录已过期')
    }

    if (c.req.method !== 'GET' && c.req.header('x-requested-with') !== 'content-admin') {
      throw new AppError('FORBIDDEN', 403, '缺少 CSRF 头')
    }

    limiter.succeed(ip)
    await next()
  })

  app.put('/api/v1/account', async (c) => {
    const session = findSession(db, readCookie(c.req.header('cookie'), 'sid'))
    if (!session) throw new AppError('UNAUTHORIZED', 401, '未登录')

    const payload = await readJson(c.req.raw)
    const currentPassword = String(payload.currentPassword ?? '')
    const nextPassword = payload.password === undefined ? '' : String(payload.password)
    const nextUsername = String(payload.username ?? '').trim()

    const user = findUser(db, session.username)
    if (!user || !verifyStoredPassword(currentPassword, user.passwordHash)) {
      throw new AppError('UNAUTHORIZED', 401, '当前密码错误')
    }

    if (nextUsername && nextUsername !== session.username) {
      if (!/^[A-Za-z0-9_.-]{3,40}$/.test(nextUsername)) {
        throw badRequest('用户名只能包含字母、数字、下划线、点与连字符，长度 3 到 40')
      }
      if (findUser(db, nextUsername)) throw badRequest('用户名已被占用')
    }

    if (nextPassword && nextPassword.length < 8) {
      throw badRequest('新密码至少 8 位')
    }

    updateUser(db, session.username, {
      username: nextUsername || undefined,
      password: nextPassword || undefined,
    })
    deleteAllSessions(db)
    c.header('Set-Cookie', clearSessionCookie(config.cookieSecure))
    writeAudit(db, {
      actor: session.username,
      action: 'account.update',
      appId: null,
      diff: JSON.stringify({ username: Boolean(nextUsername && nextUsername !== session.username), password: Boolean(nextPassword) }),
    })

    return c.json({ ok: true, data: { relogin: true } })
  })

  // ── 应用 ────────────────────────────────────
  app.get('/api/v1/apps', (c) => {
    const apps = listApps(db).map((item) => ({
      ...item,
      types: listTypes(db, item.id).map((type) => ({ type: type.type, label: type.label, builtin: type.builtin })),
    }))
    return c.json({ ok: true, data: apps })
  })

  app.post('/api/v1/apps', async (c) => {
    const payload = await readJson(c.req.raw)
    const record = createAppRecord(db, {
      id: String(payload.id ?? ''),
      name: String(payload.name ?? ''),
      description: payload.description ? String(payload.description) : undefined,
    })
    writeAudit(db, { actor: actorOf(c), action: 'app.create', appId: record.id, diff: JSON.stringify({ id: record.id }) })
    return c.json({ ok: true, data: record })
  })

  app.put('/api/v1/apps/:app', async (c) => {
    const appId = c.req.param('app')
    const payload = await readJson(c.req.raw)
    const record = updateApp(db, appId, {
      name: payload.name === undefined ? undefined : String(payload.name),
      description:
        payload.description === undefined ? undefined : payload.description ? String(payload.description) : null,
      releaseSource: payload.releaseSource === 'self' ? 'self' : payload.releaseSource === 'github' ? 'github' : undefined,
      githubRepo: payload.githubRepo === undefined ? undefined : payload.githubRepo ? String(payload.githubRepo) : null,
      mirrorTemplate:
        payload.mirrorTemplate === undefined ? undefined : payload.mirrorTemplate ? String(payload.mirrorTemplate) : null,
      githubProxyTemplate:
        payload.githubProxyTemplate === undefined
          ? undefined
          : payload.githubProxyTemplate
            ? String(payload.githubProxyTemplate)
            : null,
      verifyGithubDownload:
        payload.verifyGithubDownload === undefined ? undefined : payload.verifyGithubDownload === true,
    })
    writeAudit(db, {
      actor: actorOf(c),
      action: 'app.update',
      appId,
      diff: JSON.stringify({
        releaseSource: record.releaseSource,
        githubRepo: record.githubRepo,
        mirrorTemplate: record.mirrorTemplate,
      }),
    })
    return c.json({ ok: true, data: record })
  })

  app.get('/api/v1/apps/:app/releases', async (c) => {
    const appId = c.req.param('app')
    const record = getApp(db, appId)
    if (!record) throw notFound('应用不存在')
    if (!record.githubRepo) return c.json({ ok: true, data: [] })

    const headers: Record<string, string> = {
      Accept: 'application/vnd.github+json',
      'User-Agent': 'course-content',
    }
    if (config.github.token) headers.Authorization = `Bearer ${config.github.token}`

    try {
      const url = wrapGithub(
        `https://api.github.com/repos/${record.githubRepo}/releases?per_page=10`,
        record.githubProxyTemplate,
      )
      const response = await fetch(url, { headers, signal: AbortSignal.timeout(15000) })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      const releases = (await response.json()) as Array<{
        tag_name: string
        name: string | null
        prerelease: boolean
        draft: boolean
        published_at: string | null
        assets: Array<{ name: string; size: number; digest?: string | null; browser_download_url: string }>
      }>

      return c.json({
        ok: true,
        data: releases.map((release) => ({
          tag: release.tag_name,
          name: release.name ?? release.tag_name,
          prerelease: release.prerelease,
          draft: release.draft,
          publishedAt: release.published_at,
          assets: (release.assets ?? []).map((asset) => ({
            name: asset.name,
            size: asset.size,
            digest: asset.digest ?? null,
            url: asset.browser_download_url,
          })),
        })),
      })
    } catch (error) {
      throw new AppError('INTERNAL', 502, `无法获取 Release 列表：${error instanceof Error ? error.message : String(error)}`)
    }
  })

  // ── 类型定义 ────────────────────────────────
  function listTypesHandler(c: Context, appId: string) {
    if (!getApp(db, appId)) throw notFound(`应用不存在：${appId}`)
    return c.json({ ok: true, data: listTypes(db, appId) })
  }

  async function createTypeHandler(c: Context, appId: string) {
    const payload = await readJson(c.req.raw)
    const fields = validateFieldConfig(payload.fields ?? [])
    const record = createType(db, {
      appId,
      type: String(payload.type ?? ''),
      label: String(payload.label ?? ''),
      description: payload.description ? String(payload.description) : undefined,
      fields,
    })
    writeAudit(db, {
      actor: actorOf(c),
      action: 'type.create',
      appId,
      type: record.type,
      diff: JSON.stringify({ type: record.type, label: record.label }),
    })
    return c.json({ ok: true, data: record })
  }

  async function updateTypeHandler(c: Context, appId: string, type: string) {
    const payload = await readJson(c.req.raw)
    const fields = payload.fields === undefined ? undefined : validateFieldConfig(payload.fields)
    const before = getType(db, appId, type)
    const record = updateType(db, appId, type, {
      label: payload.label === undefined ? undefined : String(payload.label),
      description:
        payload.description === undefined ? undefined : payload.description ? String(payload.description) : null,
      fields,
    })
    writeAudit(db, {
      actor: actorOf(c),
      action: 'type.update',
      appId,
      type,
      diff: JSON.stringify({ fields: (before?.fields ?? []).length, next: record.fields.length }),
    })
    return c.json({ ok: true, data: record })
  }

  function deleteTypeHandler(c: Context, appId: string, type: string) {
    deleteType(db, appId, type)
    writeAudit(db, { actor: actorOf(c), action: 'type.delete', appId, type })
    return c.json({ ok: true, data: { deleted: true } })
  }

  app.get('/api/v1/apps/:app/types', (c) => listTypesHandler(c, c.req.param('app')))
  app.post('/api/v1/apps/:app/types', (c) => createTypeHandler(c, c.req.param('app')))
  app.put('/api/v1/apps/:app/types/:type', (c) => updateTypeHandler(c, c.req.param('app'), c.req.param('type')))
  app.delete('/api/v1/apps/:app/types/:type', (c) => deleteTypeHandler(c, c.req.param('app'), c.req.param('type')))

  // ── 文档 ────────────────────────────────────
  function listDocumentsHandler(c: Context, appId: string) {
    if (!getApp(db, appId)) throw notFound(`应用不存在：${appId}`)
    return c.json({ ok: true, data: listDocuments(db, appId) })
  }

  function getDocumentHandler(c: Context, appId: string, type: string) {
    const def = resolveType(appId, type)
    const document = getDocument(db, appId, type)

    return c.json({
      ok: true,
      data: {
        type,
        label: def.label,
        fields: def.fields,
        builtin: def.builtin,
        document,
        draft: getDraft(db, appId, type),
        revisions: listRevisions(db, appId, type).map((item) => ({
          revision: item.revision,
          note: item.note,
          createdAt: item.createdAt,
          createdBy: item.createdBy,
        })),
      },
    })
  }

  function getRevisionHandler(c: Context, appId: string, type: string, revisionText: string) {
    resolveType(appId, type)
    const revision = Number(revisionText)
    if (!Number.isInteger(revision) || revision < 1) throw badRequest('revision 必须是正整数')
    const record = getRevision(db, appId, type, revision)
    if (!record) throw notFound(`找不到版本 r${revision}`)
    return c.json({ ok: true, data: record })
  }

  async function saveDraftHandler(c: Context, appId: string, type: string) {
    const def = resolveType(appId, type)
    const payload = await readJson(c.req.raw)

    if (typeof payload.baseRevision !== 'number') throw badRequest('缺少 baseRevision')
    if (payload.body === undefined) throw badRequest('缺少 body')

    const issues = validateDocument(type, payload.body, def.fields, def.builtin)
    if (issues.length > 0) throw new AppError('VALIDATION_FAILED', 422, '内容校验未通过', issues)

    const draft = saveDraft(db, {
      appId,
      type,
      body: payload.body,
      baseRevision: payload.baseRevision,
      actor: actorOf(c),
    })
    return c.json({ ok: true, data: draft })
  }

  function discardDraftHandler(c: Context, appId: string, type: string) {
    resolveType(appId, type)
    return c.json({ ok: true, data: { removed: deleteDraft(db, appId, type) } })
  }

  async function computePreflight(
    appId: string,
    type: string,
    body: unknown,
    def: { fields: any[]; builtin: boolean },
    fast = false,
  ): Promise<PreflightReport> {
    const validation = validateDocument(type, body, def.fields, def.builtin)
    const appRecord = getApp(db, appId)!
    const result = await preflightRelease(type, withReleaseFallback(appId, type, body), config, undefined, {
      source: appRecord.releaseSource,
      repo: appRecord.githubRepo,
      mirrorTemplate: appRecord.mirrorTemplate,
      githubProxyTemplate: appRecord.githubProxyTemplate,
      // 发布走快检：只比元数据，不下载整包，避免网关先超时。
      verifyGithubDownload: fast ? false : appRecord.verifyGithubDownload,
      deep: !fast,
    })

    const report: PreflightReport = {
      valid: validation.length === 0 && result.issues.length === 0,
      validation,
      issues: result.issues,
      checks: result.checks,
      bodyHash: stableHash(body),
    }
    rememberPreflight(appId, type, report.bodyHash, report)
    return report
  }

  async function runPreflightJob(
    jobId: string,
    appId: string,
    type: string,
    body: unknown,
    def: { fields: any[]; builtin: boolean },
  ): Promise<void> {
    try {
      finishJob(jobId, await computePreflight(appId, type, body, def))
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      failJob(jobId, message)
      logger.error('预检任务失败', { jobId, appId, type, error: message })
    }
  }

  async function preflightHandler(c: Context, appId: string, type: string) {
    const def = resolveType(appId, type)
    const draft = getDraft(db, appId, type)
    const document = getDocument(db, appId, type)
    const body = draft?.body ?? document?.body
    if (body === undefined) throw notFound(`没有可预检的内容：${type}`)

    const payload = await readJson(c.req.raw, true)

    // 命令行或脚本仍可同步拿结果；界面默认走任务，避免长连接被网关掐断。
    if (payload.sync === true || c.req.query('sync') === '1') {
      return c.json({ ok: true, data: await computePreflight(appId, type, body, def, payload.fast === true) })
    }

    const job = createJob('preflight', appId, type)
    void runPreflightJob(job.id, appId, type, body, def)
    return c.json({ ok: true, data: { jobId: job.id, status: job.status } }, 202)
  }

  async function publishHandler(c: Context, appId: string, type: string) {
    const def = resolveType(appId, type)
    const payload = await readJson(c.req.raw, true)
    const force = payload.force === true

    const draft = getDraft(db, appId, type)
    const document = getDocument(db, appId, type)
    const body = draft?.body ?? document?.body
    if (body === undefined) throw notFound(`没有可发布的内容：${type}`)

    const issues = validateDocument(type, body, def.fields, def.builtin)
    if (issues.length > 0) throw new AppError('VALIDATION_FAILED', 422, '内容校验未通过', issues)

    let checks: PreflightCheck[] = []
    if (config.preflight && !force) {
      const hash = stableHash(body)
      const cached =
        typeof payload.preflightJobId === 'string'
          ? recallFromJob(payload.preflightJobId, appId, type, hash)
          : recallPreflight(appId, type, hash)

      const report = cached ?? (await computePreflight(appId, type, body, def, true))
      checks = report.checks
      if (report.issues.length > 0) {
        throw new AppError('PRECHECK_FAILED', 409, '发版预检未通过', {
          issues: report.issues,
          checks: report.checks,
          reused: Boolean(cached),
        })
      }
    }

    const result = publishDocument(db, {
      appId,
      type,
      body,
      note: typeof payload.note === 'string' ? payload.note : null,
      actor: actorOf(c),
      ip: clientIp(c.req.header('x-forwarded-for')),
      ua: c.req.header('user-agent') ?? null,
      forced: force,
    })

    const exported = exportType(appId, type, body)
    const purge = await purgeFiles(
      fileUrls({ baseUrl: config.publicBaseUrl, latestUrl: config.publicLatestUrl }, appId, [type]),
      config,
    )

    return c.json({
      ok: true,
      data: {
        revision: result.revision,
        previousRevision: result.previousRevision,
        diff: result.diff,
        export: exported,
        purge,
        forced: force,
        preflight: checks,
      },
    })
  }

  function retryExportHandler(c: Context, appId: string, type: string) {
    resolveType(appId, type)
    const document = getDocument(db, appId, type)
    if (!document) throw notFound(`尚未发布：${type}`)
    const exported = exportType(appId, type, document.body)
    if (exported.status === 'failed') throw new AppError('INTERNAL', 500, '导出失败', exported)
    return c.json({ ok: true, data: exported })
  }

  async function rollbackHandler(c: Context, appId: string, type: string, revisionText: string) {
    const def = resolveType(appId, type)
    const revision = Number(revisionText)
    if (!Number.isInteger(revision) || revision < 1) throw badRequest('revision 必须是正整数')

    const target = getRevision(db, appId, type, revision)
    if (!target) throw notFound(`找不到版本 r${revision}`)

    const issues = validateDocument(type, target.body, def.fields, def.builtin)
    if (issues.length > 0) {
      throw new AppError('VALIDATION_FAILED', 422, `历史版本 r${revision} 未通过当前校验`, issues)
    }

    const result = publishDocument(db, {
      appId,
      type,
      body: target.body,
      note: `回滚到 r${revision}`,
      actor: actorOf(c),
      ip: clientIp(c.req.header('x-forwarded-for')),
      ua: c.req.header('user-agent') ?? null,
    })

    const exported = exportType(appId, type, target.body)
    const purge = await purgeFiles(
      fileUrls({ baseUrl: config.publicBaseUrl, latestUrl: config.publicLatestUrl }, appId, [type]),
      config,
    )

    return c.json({
      ok: true,
      data: {
        revision: result.revision,
        rolledBackFrom: revision,
        export: exported,
        purge,
      },
    })
  }

  app.get('/api/v1/apps/:app/documents', (c) => listDocumentsHandler(c, c.req.param('app')))
  app.get('/api/v1/apps/:app/documents/:type', (c) => getDocumentHandler(c, c.req.param('app'), c.req.param('type')))
  app.get('/api/v1/apps/:app/documents/:type/revisions/:revision', (c) =>
    getRevisionHandler(c, c.req.param('app'), c.req.param('type'), c.req.param('revision')),
  )
  app.put('/api/v1/apps/:app/documents/:type', (c) => saveDraftHandler(c, c.req.param('app'), c.req.param('type')))
  app.delete('/api/v1/apps/:app/documents/:type/draft', (c) =>
    discardDraftHandler(c, c.req.param('app'), c.req.param('type')),
  )
  app.post('/api/v1/apps/:app/documents/:type/preflight', (c) =>
    preflightHandler(c, c.req.param('app'), c.req.param('type')),
  )
  app.post('/api/v1/apps/:app/documents/:type/publish', (c) => publishHandler(c, c.req.param('app'), c.req.param('type')))
  app.post('/api/v1/apps/:app/documents/:type/export', (c) =>
    retryExportHandler(c, c.req.param('app'), c.req.param('type')),
  )
  app.post('/api/v1/apps/:app/documents/:type/rollback/:revision', (c) =>
    rollbackHandler(c, c.req.param('app'), c.req.param('type'), c.req.param('revision')),
  )

  // 旧路径映射到默认应用，保持兼容
  app.get('/api/v1/documents', (c) => listDocumentsHandler(c, DEFAULT_APP_ID))
  app.get('/api/v1/documents/:type', (c) => getDocumentHandler(c, DEFAULT_APP_ID, c.req.param('type')))
  app.get('/api/v1/documents/:type/revisions/:revision', (c) =>
    getRevisionHandler(c, DEFAULT_APP_ID, c.req.param('type'), c.req.param('revision')),
  )
  app.put('/api/v1/documents/:type', (c) => saveDraftHandler(c, DEFAULT_APP_ID, c.req.param('type')))
  app.delete('/api/v1/documents/:type/draft', (c) => discardDraftHandler(c, DEFAULT_APP_ID, c.req.param('type')))
  app.post('/api/v1/documents/:type/preflight', (c) => preflightHandler(c, DEFAULT_APP_ID, c.req.param('type')))
  app.post('/api/v1/documents/:type/publish', (c) => publishHandler(c, DEFAULT_APP_ID, c.req.param('type')))
  app.post('/api/v1/documents/:type/export', (c) => retryExportHandler(c, DEFAULT_APP_ID, c.req.param('type')))
  app.post('/api/v1/documents/:type/rollback/:revision', (c) =>
    rollbackHandler(c, DEFAULT_APP_ID, c.req.param('type'), c.req.param('revision')),
  )

  app.get('/api/v1/audit', (c) => {
    const limit = Number(c.req.query('limit') ?? '50')
    const appId = c.req.query('app') || undefined
    return c.json({ ok: true, data: listAudit(db, Number.isFinite(limit) ? limit : 50, appId) })
  })

  app.get('/api/v1/release-checks', (c) => {
    const appId = c.req.query('app') || undefined
    const limit = Number(c.req.query('limit') ?? '30')
    return c.json({ ok: true, data: listReleaseChecks(db, appId, Number.isFinite(limit) ? limit : 30) })
  })

  app.post('/api/v1/release-checks/run', async (c) => {
    const payload = await readJson(c.req.raw, true)
    const appId = typeof payload.app === 'string' ? payload.app : c.req.query('app')
    const results = appId ? [await runReleaseCheck(db, appId, config)] : await runAllReleaseChecks(db, config)
    return c.json({ ok: true, data: results })
  })

  app.get('/api/v1/jobs/:id', (c) => {
    const job = getJob(c.req.param('id'))
    if (!job) throw notFound('任务不存在或已过期，请重新发起')
    return c.json({ ok: true, data: job })
  })

  app.get('/api/v1/exports/verify', (c) => {
    return c.json({ ok: true, data: verifyAllExports(db, config.exportDir) })
  })

  app.post('/api/v1/exports/reconcile', (c) => {
    const fixed = reconcileExports(db, config.exportDir)
    if (fixed.length > 0) {
      writeAudit(db, {
        actor: actorOf(c),
        action: 'export.reconcile',
        diff: JSON.stringify(fixed.map((item) => ({ app: item.appId, type: item.type, status: item.status }))),
      })
      logger.warn('导出文件与数据库不一致，已按数据库重写', { count: fixed.length })
    }
    return c.json({ ok: true, data: { fixed } })
  })

  app.get('/api/v1/stats', (c) => {
    const appId = c.req.query('app') || DEFAULT_APP_ID
    if (!getApp(db, appId)) throw notFound(`应用不存在：${appId}`)
    const days = Math.min(Math.max(Number(c.req.query('days') ?? '7'), 1), 90)
    return c.json({ ok: true, data: contentStats(db, appId, days) })
  })

  const publicDir = path.resolve(import.meta.dirname, '../public')
  app.use('/admin', serveStatic({ root: publicDir, rewriteRequestPath: () => '/admin/index.html' }))
  app.use('/admin/*', serveStatic({ root: publicDir }))

  app.notFound((c) => c.json({ ok: false, error: { code: 'NOT_FOUND', message: '接口不存在' } }, 404))

  return app
}

const MAX_BODY_BYTES = Number(process.env.MAX_BODY_BYTES ?? 1024 * 1024)

async function readJson(request: Request, allowEmpty = false): Promise<Record<string, any>> {
  const declared = Number(request.headers.get('content-length') ?? '0')
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) {
    throw new AppError('BAD_REQUEST', 413, '请求体过大，上限 1 MB')
  }

  const text = await request.text()
  if (Buffer.byteLength(text, 'utf8') > MAX_BODY_BYTES) {
    throw new AppError('BAD_REQUEST', 413, '请求体过大，上限 1 MB')
  }
  if (!text.trim()) {
    if (allowEmpty) return {}
    throw badRequest('请求体不能为空')
  }
  try {
    const parsed = JSON.parse(text)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw badRequest('请求体必须是 JSON 对象')
    }
    return parsed as Record<string, any>
  } catch (error) {
    if (error instanceof AppError) throw error
    throw badRequest('请求体不是合法 JSON')
  }
}

