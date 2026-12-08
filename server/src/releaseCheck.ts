import type { Db } from './db.js'
import type { AppConfig } from './config.js'
import { getApp, listApps } from './repos/apps.js'
import { getDocument } from './repos/content.js'
import { preflightRelease, type PreflightCheck } from './preflight.js'
import type { ValidationIssue } from './types.js'

export interface ReleaseCheckResult {
  appId: string
  checkedAt: string
  status: 'ok' | 'failed'
  currentVersion: string | null
  latestVersion: string | null
  issues: ValidationIssue[]
  checks: PreflightCheck[]
}

function compareVersion(left: string, right: string): number {
  const a = /^v?(\d+)\.(\d+)\.(\d+)/.exec(left)
  const b = /^v?(\d+)\.(\d+)\.(\d+)/.exec(right)
  if (!a || !b) return 0
  for (let index = 1; index <= 3; index += 1) {
    const diff = Number(a[index]) - Number(b[index])
    if (diff !== 0) return diff
  }
  return 0
}

async function fetchLatestTag(repo: string, config: AppConfig): Promise<string | null> {
  const headers: Record<string, string> = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'course-content',
  }
  if (config.github.token) headers.Authorization = `Bearer ${config.github.token}`

  try {
    const response = await fetch(`https://api.github.com/repos/${repo}/releases/latest`, {
      headers,
      signal: AbortSignal.timeout(10000),
    })
    if (!response.ok) return null
    const release = (await response.json()) as { tag_name?: string; prerelease?: boolean; draft?: boolean }
    if (release.draft || release.prerelease) return null
    return release.tag_name ?? null
  } catch {
    return null
  }
}

export async function runReleaseCheck(db: Db, appId: string, config: AppConfig): Promise<ReleaseCheckResult> {
  const app = getApp(db, appId)
  if (!app) throw new Error(`应用不存在：${appId}`)

  const packageInfo = getDocument(db, appId, 'package_info')?.body as any
  const latest = getDocument(db, appId, 'latest')?.body as any
  const body = packageInfo ?? latest
  const type = packageInfo ? 'package_info' : 'latest'
  const currentVersion = body?.version ? String(body.version) : null

  const issues: ValidationIssue[] = []
  const checks: PreflightCheck[] = []
  let latestVersion: string | null = null

  if (!body) {
    issues.push({ path: 'version', message: '该应用尚未发布版本内容' })
  } else {
    const result = await preflightRelease(type, body, config, latest?.download_url, {
      source: app.releaseSource,
      repo: app.githubRepo,
      mirrorTemplate: app.mirrorTemplate,
      githubProxyTemplate: app.githubProxyTemplate,
      // 定时检查不下载安装包：29 MB × 每 15 分钟会浪费带宽，只做元数据与 CDN 校验。
      verifyGithubDownload: false,
    })
    issues.push(...result.issues)
    checks.push(...result.checks)
  }

  if (app.releaseSource === 'github' && app.githubRepo && currentVersion) {
    latestVersion = await fetchLatestTag(app.githubRepo, config)
    if (latestVersion && compareVersion(latestVersion, currentVersion) > 0) {
      issues.push({
        path: 'release',
        message: `GitHub 已有新版本 ${latestVersion}，线上仍是 ${currentVersion}`,
      })
    }
    checks.push({
      name: 'GitHub 最新版本',
      status: latestVersion ? 'ok' : 'skipped',
      detail: latestVersion ?? '无法获取',
    })
  }

  const checkedAt = new Date().toISOString()
  const status: 'ok' | 'failed' = issues.length > 0 ? 'failed' : 'ok'

  db.prepare(
    'INSERT INTO release_checks (app_id, checked_at, status, summary, detail) VALUES (?, ?, ?, ?, ?)',
  ).run(
    appId,
    checkedAt,
    status,
    issues.length > 0 ? issues[0]!.message : '检查通过',
    JSON.stringify({ issues, checks, currentVersion, latestVersion }),
  )

  db.prepare(
    `DELETE FROM release_checks WHERE id NOT IN (
       SELECT id FROM release_checks WHERE app_id = ? ORDER BY id DESC LIMIT 50
     ) AND app_id = ?`,
  ).run(appId, appId)

  return { appId, checkedAt, status, currentVersion, latestVersion, issues, checks }
}

export async function runAllReleaseChecks(db: Db, config: AppConfig): Promise<ReleaseCheckResult[]> {
  const results: ReleaseCheckResult[] = []
  for (const app of listApps(db)) {
    try {
      results.push(await runReleaseCheck(db, app.id, config))
    } catch (error) {
      console.error('[release-check]', app.id, error)
    }
  }
  return results
}

export interface ReleaseCheckRow {
  id: number
  app_id: string
  checked_at: string
  status: string
  summary: string | null
  detail: string | null
}

export function listReleaseChecks(db: Db, appId: string | undefined, limit = 30): ReleaseCheckRow[] {
  const size = Math.min(Math.max(limit, 1), 100)
  const rows = appId
    ? (db.prepare('SELECT * FROM release_checks WHERE app_id = ? ORDER BY id DESC LIMIT ?').all(appId, size) as ReleaseCheckRow[])
    : (db.prepare('SELECT * FROM release_checks ORDER BY id DESC LIMIT ?').all(size) as ReleaseCheckRow[])
  return rows
}
