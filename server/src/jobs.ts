import { createHash } from 'node:crypto'
import type { PreflightReport } from './types.js'

// 进程内任务表：预检可能要下载安装包，不能占着 HTTP 连接等两分钟。
// 进程重启后未完成的任务会消失，前端按 404 提示重新发起即可。

export type JobStatus = 'running' | 'done' | 'failed'
export type JobKind = 'preflight'

export interface JobRecord {
  id: string
  kind: JobKind
  appId: string
  type: string
  status: JobStatus
  result: unknown
  error: string | null
  createdAt: string
  finishedAt: string | null
}

const JOB_TTL_MS = 30 * 60 * 1000
const jobs = new Map<string, JobRecord>()

function expired(job: JobRecord): boolean {
  return Date.now() - new Date(job.createdAt).getTime() > JOB_TTL_MS
}

function sweep(): void {
  for (const [id, job] of jobs) {
    if (expired(job)) jobs.delete(id)
  }
}

export function createJob(kind: JobKind, appId: string, type: string): JobRecord {
  sweep()
  const job: JobRecord = {
    id: createHash('sha256')
      .update(`${Date.now()}-${Math.random()}-${appId}-${type}`)
      .digest('hex')
      .slice(0, 16),
    kind,
    appId,
    type,
    status: 'running',
    result: null,
    error: null,
    createdAt: new Date().toISOString(),
    finishedAt: null,
  }
  jobs.set(job.id, job)
  return job
}

export function getJob(id: string): JobRecord | null {
  const job = jobs.get(id)
  if (!job) return null
  if (expired(job)) {
    jobs.delete(id)
    return null
  }
  return job
}

export function finishJob(id: string, result: unknown): void {
  const job = jobs.get(id)
  if (!job) return
  job.status = 'done'
  job.result = result
  job.finishedAt = new Date().toISOString()
}

export function failJob(id: string, message: string): void {
  const job = jobs.get(id)
  if (!job) return
  job.status = 'failed'
  job.error = message
  job.finishedAt = new Date().toISOString()
}

export function listJobs(appId: string, type: string, limit = 10): JobRecord[] {
  sweep()
  return [...jobs.values()]
    .filter((job) => job.appId === appId && job.type === type)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, limit)
}

// ── 预检结果缓存 ─────────────────────────────
// 预检通过后 15 分钟内发布时直接复用，避免发布请求再次下载安装包。

interface CacheEntry {
  hash: string
  result: PreflightReport
  at: number
}

const CACHE_TTL_MS = 15 * 60 * 1000
const cache = new Map<string, CacheEntry>()

// 键顺序不同的等价 JSON 应得到同一个哈希。
export function stableHash(value: unknown): string {
  const normalize = (input: unknown): unknown => {
    if (Array.isArray(input)) return input.map(normalize)
    if (input && typeof input === 'object') {
      return Object.fromEntries(
        Object.keys(input as Record<string, unknown>)
          .sort()
          .map((key) => [key, normalize((input as Record<string, unknown>)[key])]),
      )
    }
    return input
  }
  return createHash('sha256').update(JSON.stringify(normalize(value))).digest('hex')
}

export function rememberPreflight(appId: string, type: string, hash: string, result: PreflightReport): void {
  cache.set(`${appId}:${type}`, { hash, result, at: Date.now() })
}

export function recallPreflight(appId: string, type: string, hash: string): PreflightReport | null {
  const entry = cache.get(`${appId}:${type}`)
  if (!entry) return null
  if (entry.hash !== hash) return null
  if (Date.now() - entry.at > CACHE_TTL_MS) {
    cache.delete(`${appId}:${type}`)
    return null
  }
  return entry.result
}

export function recallFromJob(jobId: string, appId: string, type: string, hash: string): PreflightReport | null {
  const job = getJob(jobId)
  if (!job || job.status !== 'done') return null
  if (job.appId !== appId || job.type !== type) return null
  const result = job.result as PreflightReport | null
  if (!result || result.bodyHash !== hash) return null
  return result
}
