import { createHash } from 'node:crypto'
import type { AppConfig } from './config.js'
import type { ValidationIssue } from './types.js'

export interface PreflightCheck {
  name: string
  status: 'ok' | 'failed' | 'skipped'
  detail: string
}

export interface PreflightResult {
  issues: ValidationIssue[]
  checks: PreflightCheck[]
}

const RELEASE_TYPES = new Set(['package_info', 'latest'])

export interface ReleaseSettings {
  source: 'github' | 'self'
  repo?: string | null
  mirrorTemplate?: string | null
  githubProxyTemplate?: string | null
  verifyGithubDownload?: boolean
  // false 表示发布快检：只做元数据与长度，不下载整包算哈希。
  deep?: boolean
}

export async function preflightRelease(
  type: string,
  body: any,
  config: AppConfig,
  fallbackUrl?: string,
  settings: ReleaseSettings = { source: 'github' },
): Promise<PreflightResult> {
  const issues: ValidationIssue[] = []
  const checks: PreflightCheck[] = []
  const deep = settings.deep !== false

  if (!RELEASE_TYPES.has(type)) {
    return { issues, checks: [{ name: '预检', status: 'skipped', detail: '非发版类型，跳过' }] }
  }

  const url = String(body?.download_url ?? body?.downloadUrl ?? fallbackUrl ?? '').trim()
  const usableUrl = /^https:\/\//i.test(url)

  if (!url) {
    issues.push({ path: 'download_url', message: '缺少可用的 https 下载地址' })
    checks.push({ name: 'CDN 可访问', status: 'skipped', detail: '没有下载地址，跳过 CDN 探测' })
  } else if (!usableUrl) {
    issues.push({ path: 'download_url', message: '下载地址必须是 https' })
    checks.push({ name: 'CDN 可访问', status: 'skipped', detail: '地址不是 https，跳过 CDN 探测' })
  } else {
    await checkCdn(url, body, issues, checks, deep)
  }

  const mirror = String(settings.mirrorTemplate ?? '').trim()
  if (mirror) {
    await checkMirror(mirror, body, issues, checks, deep)
  }

  if (settings.source === 'self') {
    checks.push({ name: '发布来源', status: 'ok', detail: '自分发，只校验 CDN 文件' })
    if (!String(body?.sha256 ?? '').trim()) {
      issues.push({ path: 'sha256', message: '自分发模式必须提供 sha256，否则无法确认文件完整' })
    }
  } else {
    // 只认应用配置，不用全局默认值兜底，否则“清空仓库”无法真正停用检查。
    const repo = String(settings.repo ?? '').trim()
    if (!repo) {
      issues.push({ path: 'release', message: '发布来源是 GitHub，但没有配置仓库' })
      checks.push({ name: 'GitHub Release', status: 'failed', detail: '未配置仓库' })
    } else {
      const github = await checkGithub(body, config, repo, settings)
      checks.push(...github.checks)
      issues.push(...github.issues)
    }
  }

  return { issues, checks }
}

interface AssetProbe {
  ok: boolean
  status: number
  length: number | null
  contentType: string
  detail?: string
}

// HEAD 在部分 CDN 上会丢掉 Content-Length，退化为 Range 请求读取 Content-Range 总长度。
async function probeAsset(url: string): Promise<AssetProbe> {
  const probeUrl = `${url}${url.includes('?') ? '&' : '?'}probe=${Date.now()}`

  try {
    const head = await fetch(probeUrl, { method: 'HEAD', signal: AbortSignal.timeout(8000) })
    const length = Number(head.headers.get('content-length') ?? NaN)
    const contentType = head.headers.get('content-type') ?? ''

    if (head.ok && Number.isFinite(length) && length > 0) {
      return { ok: true, status: head.status, length, contentType }
    }

    const range = await fetch(probeUrl, {
      headers: { Range: 'bytes=0-1023' },
      signal: AbortSignal.timeout(10000),
    })
    const contentRange = range.headers.get('content-range') ?? ''
    const total = Number(contentRange.split('/')[1])
    const rangeType = range.headers.get('content-type') ?? contentType

    if ((range.status === 206 || range.ok) && Number.isFinite(total) && total > 0) {
      return { ok: true, status: range.status, length: total, contentType: rangeType }
    }

    return {
      ok: head.ok || range.ok,
      status: range.status || head.status,
      length: null,
      contentType: rangeType,
      detail: head.ok ? '未返回文件长度' : `HTTP ${head.status}`,
    }
  } catch (error) {
    return { ok: false, status: 0, length: null, contentType: '', detail: describeError(error) }
  }
}

async function checkCdn(
  url: string,
  body: any,
  issues: ValidationIssue[],
  checks: PreflightCheck[],
  deep: boolean,
): Promise<void> {
  const probe = await probeAsset(url)
  const expectedSize = Number(body?.file_size ?? 0)
  const expectedSha = String(body?.sha256 ?? '').trim().toLowerCase()

  if (probe.ok && probe.length !== null) {
    checks.push({ name: 'CDN 可访问', status: 'ok', detail: `HTTP ${probe.status}，${probe.length} 字节` })
  } else if (probe.ok) {
    checks.push({ name: 'CDN 可访问', status: 'skipped', detail: '可访问，但无法获取文件长度' })
  } else {
    checks.push({ name: 'CDN 可访问', status: 'failed', detail: probe.detail ?? '无法访问' })
    issues.push({ path: 'download_url', message: probe.detail ?? '下载地址无法访问' })
  }

  if (probe.contentType.includes('text/html')) {
    issues.push({ path: 'download_url', message: '下载地址返回 HTML，不是安装包' })
  }

  if (probe.length !== null && expectedSize > 0 && probe.length !== expectedSize) {
    issues.push({ path: 'file_size', message: `文件大小不一致：JSON 为 ${expectedSize}，CDN 为 ${probe.length}` })
    checks.push({ name: '文件大小', status: 'failed', detail: `${expectedSize} 对比 ${probe.length}` })
  } else if (probe.length !== null && expectedSize > 0) {
    checks.push({ name: '文件大小', status: 'ok', detail: `${probe.length} 字节` })
  }

  let hashVerified = false
  let sizeChecked = probe.length !== null && expectedSize > 0
  if (expectedSha && !deep) {
    checks.push({ name: 'CDN 哈希', status: 'skipped', detail: '发布快检未下载整包，完整校验请点预检' })
  } else if (expectedSha) {
    try {
      const probeUrl = `${url}${url.includes('?') ? '&' : '?'}probe=${Date.now()}`
      const response = await fetch(probeUrl, { signal: AbortSignal.timeout(60000) })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      const buffer = Buffer.from(await response.arrayBuffer())
      const actual = createHash('sha256').update(buffer).digest('hex')
      hashVerified = actual === expectedSha

      if (hashVerified) {
        checks.push({ name: 'CDN 哈希', status: 'ok', detail: actual })
        if (probe.length === null && expectedSize > 0) {
          sizeChecked = true
          if (buffer.length === expectedSize) {
            checks.push({ name: '文件大小', status: 'ok', detail: `${buffer.length} 字节（下载校验）` })
          } else {
            issues.push({
              path: 'file_size',
              message: `文件大小不一致：JSON 为 ${expectedSize}，实际下载为 ${buffer.length}`,
            })
            checks.push({ name: '文件大小', status: 'failed', detail: `${expectedSize} 对比 ${buffer.length}` })
          }
        }
      } else {
        issues.push({ path: 'sha256', message: `CDN 文件哈希不一致：JSON 为 ${expectedSha}，实际为 ${actual}` })
        checks.push({ name: 'CDN 哈希', status: 'failed', detail: `${expectedSha} 对比 ${actual}` })
      }
    } catch (error) {
      checks.push({ name: 'CDN 哈希', status: 'failed', detail: describeError(error) })
      issues.push({ path: 'sha256', message: '无法下载安装包校验哈希' })
    }
  } else if (expectedSha) {
    checks.push({ name: 'CDN 哈希', status: 'skipped', detail: '未提供 sha256' })
  } else {
    checks.push({ name: 'CDN 哈希', status: 'skipped', detail: '未提供 sha256' })
  }

  if (probe.length === null && !sizeChecked) {
    if (hashVerified) {
      checks.push({ name: '文件大小', status: 'skipped', detail: '未取到长度，已用哈希校验' })
    } else if (expectedSha) {
      checks.push({ name: '文件大小', status: 'skipped', detail: '未取到长度，发布快检未下载整包' })
    } else if (probe.ok) {
      issues.push({ path: 'file_size', message: '无法确认文件长度，且没有 sha256 可供校验' })
      checks.push({ name: '文件大小', status: 'failed', detail: '缺少长度与哈希' })
    }
  }
}

async function checkMirror(
  template: string,
  body: any,
  issues: ValidationIssue[],
  checks: PreflightCheck[],
  deep: boolean,
): Promise<void> {
  const version = String(body?.version ?? '').trim()
  const file = String(body?.file_name ?? 'app-release.apk')
  if (!version) {
    checks.push({ name: '加速镜像', status: 'skipped', detail: '没有版本号，无法拼镜像地址' })
    return
  }

  const url = template
    .replace(/\{version\}/g, version)
    .replace(/\{tag\}/g, version.startsWith('v') ? version : `v${version}`)
    .replace(/\{file\}/g, file)

  const probe = await probeAsset(url)
  if (!probe.ok) {
    issues.push({ path: 'mirror', message: `加速镜像不可访问：${probe.detail ?? '未知原因'}` })
    checks.push({ name: '加速镜像', status: 'failed', detail: probe.detail ?? url })
    return
  }

  checks.push({
    name: '加速镜像',
    status: 'ok',
    detail: probe.length === null ? '可访问' : `HTTP ${probe.status}，${probe.length} 字节`,
  })

  const expectedSha = String(body?.sha256 ?? '').trim().toLowerCase()
  const expectedSize = Number(body?.file_size ?? 0)

  if (expectedSha && !deep) {
    checks.push({ name: '镜像哈希', status: 'skipped', detail: '发布快检未下载镜像文件' })
  } else if (expectedSha) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(120000) })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      const buffer = Buffer.from(await response.arrayBuffer())
      const actual = createHash('sha256').update(buffer).digest('hex')
      if (actual === expectedSha) {
        checks.push({ name: '镜像哈希', status: 'ok', detail: actual })
      } else {
        issues.push({ path: 'mirror', message: `镜像文件哈希不一致：JSON 为 ${expectedSha}，镜像为 ${actual}` })
        checks.push({ name: '镜像哈希', status: 'failed', detail: `${expectedSha} 对比 ${actual}` })
      }
    } catch (error) {
      issues.push({ path: 'mirror', message: '镜像文件无法下载校验' })
      checks.push({ name: '镜像哈希', status: 'failed', detail: describeError(error) })
    }
  } else if (probe.length !== null && expectedSize > 0 && probe.length !== expectedSize) {
    issues.push({ path: 'mirror', message: `镜像文件大小不一致：${expectedSize} 对比 ${probe.length}` })
    checks.push({ name: '镜像哈希', status: 'skipped', detail: '没有 sha256，仅比较大小' })
  } else {
    checks.push({ name: '镜像哈希', status: 'skipped', detail: '未提供 sha256' })
  }
}

// 代理模板用于后台访问 GitHub：{url} 会被替换成完整的 GitHub 地址。
export function wrapGithub(url: string, template?: string | null): string {
  const value = String(template ?? '').trim()
  if (!value) return url
  if (value.includes('{url}')) return value.replace(/\{url\}/g, url)
  return `${value.replace(/\/+$/, '')}/${url}`
}

// 第三方代理可用性不受控：代理失败时回退直连，避免代理故障直接阻塞发布。
async function fetchViaProxy(
  url: string,
  template: string | null | undefined,
  init: RequestInit,
  timeoutMs: number,
): Promise<{ response: Response; via: 'proxy' | 'direct'; proxyError?: string }> {
  const proxied = wrapGithub(url, template)
  if (proxied === url) {
    return { response: await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) }), via: 'direct' }
  }

  try {
    const response = await fetch(proxied, { ...init, signal: AbortSignal.timeout(timeoutMs) })
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    return { response, via: 'proxy' }
  } catch (error) {
    return {
      response: await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) }),
      via: 'direct',
      proxyError: describeError(error),
    }
  }
}

async function checkGithub(
  body: any,
  config: AppConfig,
  repoValue: string,
  settings: ReleaseSettings,
): Promise<{ issues: ValidationIssue[]; checks: PreflightCheck[] }> {
  const issues: ValidationIssue[] = []
  const checks: PreflightCheck[] = []
  const repo = repoValue.trim()
  const version = String(body?.version ?? '').trim()

  if (!repo) {
    return { issues, checks: [{ name: 'GitHub Release', status: 'skipped', detail: '该应用未配置 GitHub 仓库' }] }
  }
  if (!version) {
    return { issues, checks: [{ name: 'GitHub Release', status: 'skipped', detail: '内容里没有版本号' }] }
  }

  const tag = version.startsWith('v') ? version : `v${version}`
  const headers: Record<string, string> = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'course-content',
  }
  if (config.github.token) headers.Authorization = `Bearer ${config.github.token}`

  try {
    const apiUrl = `https://api.github.com/repos/${repo}/releases/tags/${tag}`
    const { response, via, proxyError } = await fetchViaProxy(apiUrl, settings.githubProxyTemplate, { headers }, 15000)
    if (via === 'direct' && proxyError) {
      checks.push({ name: 'GitHub 代理', status: 'failed', detail: `代理不可用，已回退直连：${proxyError}` })
    }

    if (!response.ok) {
      issues.push({ path: 'version', message: `GitHub 上找不到 Release ${tag}（HTTP ${response.status}）` })
      return { issues, checks: [{ name: 'GitHub Release', status: 'failed', detail: `HTTP ${response.status}` }] }
    }

    const release = (await response.json()) as {
      prerelease?: boolean
      draft?: boolean
      assets?: Array<{ name: string; size: number; state: string; digest?: string | null }>
    }

    if (release.draft || release.prerelease) {
      issues.push({ path: 'version', message: '该 Release 是草稿或预发布，不能作为正式版本' })
    }

    const assetName = String(body?.file_name ?? 'app-release.apk')
    const asset = (release.assets ?? []).find((item) => item.name === assetName)

    if (!asset) {
      issues.push({ path: 'file_name', message: `Release ${tag} 中没有 ${assetName}` })
      return { issues, checks: [{ name: 'GitHub Release', status: 'failed', detail: '未找到安装包资源' }] }
    }

    if (asset.state !== 'uploaded') {
      issues.push({ path: 'file_name', message: `安装包资源状态为 ${asset.state}，尚未上传完成` })
    }

    const expectedSha = String(body?.sha256 ?? '').trim().toLowerCase()
    if (asset.digest?.startsWith('sha256:') && expectedSha) {
      const digest = asset.digest.slice('sha256:'.length).toLowerCase()
      if (digest !== expectedSha) {
        issues.push({ path: 'sha256', message: `GitHub 资源哈希不一致：JSON 为 ${expectedSha}，GitHub 为 ${digest}` })
        checks.push({ name: 'GitHub 哈希', status: 'failed', detail: `${expectedSha} 对比 ${digest}` })
      } else {
        checks.push({ name: 'GitHub 哈希', status: 'ok', detail: digest })
      }
    } else {
      checks.push({ name: 'GitHub 哈希', status: 'skipped', detail: 'GitHub 未提供 digest' })
    }

    if (asset.size > 0 && Number(body?.file_size ?? 0) > 0 && asset.size !== Number(body.file_size)) {
      issues.push({
        path: 'file_size',
        message: `GitHub 资源大小不一致：JSON 为 ${body.file_size}，GitHub 为 ${asset.size}`,
      })
    }

    const releaseOk = issues.length === 0

    if (settings.verifyGithubDownload && expectedSha) {
      const downloadUrl = `https://github.com/${repo}/releases/download/${tag}/${assetName}`
      try {
        const download = await fetchViaProxy(downloadUrl, settings.githubProxyTemplate, {}, 180000)
        const fileResponse = download.response
        if (via === 'proxy' && download.via === 'direct' && download.proxyError) {
          checks.push({ name: 'GitHub 代理', status: 'failed', detail: `下载代理不可用，已回退直连` })
        }
        if (!fileResponse.ok) throw new Error(`HTTP ${fileResponse.status}`)
        const buffer = Buffer.from(await fileResponse.arrayBuffer())
        const actual = createHash('sha256').update(buffer).digest('hex')
        if (actual === expectedSha) {
          checks.push({ name: 'GitHub 文件哈希', status: 'ok', detail: actual })
        } else {
          issues.push({
            path: 'sha256',
            message: `GitHub 安装包哈希不一致：JSON 为 ${expectedSha}，GitHub 文件为 ${actual}`,
          })
          checks.push({ name: 'GitHub 文件哈希', status: 'failed', detail: `${expectedSha} 对比 ${actual}` })
        }
      } catch (error) {
        issues.push({ path: 'sha256', message: '无法从 GitHub 下载安装包校验哈希，可配置代理' })
        checks.push({ name: 'GitHub 文件哈希', status: 'failed', detail: describeError(error) })
      }
    }

    checks.push({ name: 'GitHub Release', status: releaseOk ? 'ok' : 'failed', detail: tag })
  } catch (error) {
    issues.push({ path: 'version', message: '无法访问 GitHub Release' })
    checks.push({ name: 'GitHub Release', status: 'failed', detail: describeError(error) })
  }

  return { issues, checks }
}

function describeError(error: unknown): string {
  if (error instanceof Error) {
    if (error.name === 'TimeoutError') return '请求超时'
    return error.message
  }
  return String(error)
}
