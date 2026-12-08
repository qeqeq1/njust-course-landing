import type {
  AppRecord,
  AuditEntry,
  DocumentDetail,
  DocumentSummary,
  ExportIssue,
  JobRecord,
  PreflightReport,
  PublishResult,
  RevisionDetail,
  TypeDef,
} from './types'

// 登录态由 HttpOnly Cookie 承载，前端不再保存口令。

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message)
  }
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers)
  headers.set('X-Requested-With', 'content-admin')
  if (init.body !== undefined) headers.set('Content-Type', 'application/json')

  const response = await fetch(path, { ...init, headers, credentials: 'same-origin' })
  const text = await response.text()
  let payload: any = null
  try {
    payload = text ? JSON.parse(text) : null
  } catch {
    throw new ApiError(response.status, 'BAD_RESPONSE', '响应不是 JSON')
  }

  if (response.status === 401 && path !== '/api/v1/login') {
    window.dispatchEvent(new CustomEvent('content-auth-expired'))
  }

  if (!response.ok || payload?.ok === false) {
    throw new ApiError(
      response.status,
      payload?.error?.code ?? 'HTTP_ERROR',
      payload?.error?.message ?? `HTTP ${response.status}`,
      payload?.error?.details,
    )
  }

  return payload.data as T
}

const base = (app: string) => `/api/v1/apps/${encodeURIComponent(app)}`

export const api = {
  session() {
    return request<{ authenticated: boolean; username: string | null }>('/api/v1/session')
  },
  login(username: string, password: string) {
    return request<{ username: string; expiresAt: string }>('/api/v1/login', {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    })
  },
  logout() {
    return request<{ loggedOut: boolean }>('/api/v1/logout', { method: 'POST', body: '{}' })
  },
  stats(app: string, days = 7) {
    return request<{
      days: number
      total: number
      types: Array<{ type: string; count: number; notModified: number; lastAt: string | null }>
      daily: Array<{ date: string; count: number }>
    }>(`/api/v1/stats?app=${encodeURIComponent(app)}&days=${days}`)
  },
  health() {
    return request<{ db: string; exportDir: string; adminTokenConfigured: boolean; esaConfigured: boolean; preflight: boolean }>(
      '/api/v1/health',
    )
  },
  releases(app: string) {
    return request<
      Array<{
        tag: string
        name: string
        prerelease: boolean
        draft: boolean
        publishedAt: string | null
        assets: Array<{ name: string; size: number; digest: string | null; url: string }>
      }>
    >(`/api/v1/apps/${encodeURIComponent(app)}/releases`)
  },
  listApps() {
    return request<AppRecord[]>('/api/v1/apps')
  },
  createApp(payload: { id: string; name: string; description?: string }) {
    return request<AppRecord>('/api/v1/apps', { method: 'POST', body: JSON.stringify(payload) })
  },
  updateAccount(payload: { currentPassword: string; username?: string; password?: string }) {
    return request<{ relogin: boolean }>('/api/v1/account', { method: 'PUT', body: JSON.stringify(payload) })
  },
  releaseChecks(app: string, limit = 30) {
    return request<Array<{ id: number; app_id: string; checked_at: string; status: string; summary: string | null; detail: string | null }>>(
      `/api/v1/release-checks?app=${encodeURIComponent(app)}&limit=${limit}`,
    )
  },
  runReleaseChecks(app: string) {
    return request<Array<{ appId: string; status: string; currentVersion: string | null; latestVersion: string | null }>>(
      '/api/v1/release-checks/run',
      { method: 'POST', body: JSON.stringify({ app }) },
    )
  },
  updateApp(app: string, payload: {
    name?: string
    description?: string | null
    releaseSource?: 'github' | 'self'
    githubRepo?: string | null
    mirrorTemplate?: string | null
    githubProxyTemplate?: string | null
    verifyGithubDownload?: boolean
  }) {
    return request<AppRecord>(`/api/v1/apps/${encodeURIComponent(app)}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    })
  },
  listTypes(app: string) {
    return request<TypeDef[]>(`${base(app)}/types`)
  },
  createType(app: string, payload: { type: string; label: string; description?: string }) {
    return request<TypeDef>(`${base(app)}/types`, { method: 'POST', body: JSON.stringify(payload) })
  },
  updateType(app: string, type: string, payload: { label?: string; description?: string | null; fields?: unknown }) {
    return request<TypeDef>(`${base(app)}/types/${type}`, { method: 'PUT', body: JSON.stringify(payload) })
  },
  deleteType(app: string, type: string) {
    return request(`${base(app)}/types/${type}`, { method: 'DELETE' })
  },
  listDocuments(app: string) {
    return request<DocumentSummary[]>(`${base(app)}/documents`)
  },
  getRevision(app: string, type: string, revision: number) {
    return request<RevisionDetail>(`${base(app)}/documents/${type}/revisions/${revision}`)
  },
  getDocument(app: string, type: string) {
    return request<DocumentDetail>(`${base(app)}/documents/${type}`)
  },
  saveDraft(app: string, type: string, body: unknown, baseRevision: number) {
    return request(`${base(app)}/documents/${type}`, {
      method: 'PUT',
      body: JSON.stringify({ body, baseRevision }),
    })
  },
  discardDraft(app: string, type: string) {
    return request(`${base(app)}/documents/${type}/draft`, { method: 'DELETE' })
  },
  // 预检在后台跑，返回任务号；下载安装包时可能耗时一两分钟。
  startPreflight(app: string, type: string) {
    return request<{ jobId: string; status: string }>(`${base(app)}/documents/${type}/preflight`, {
      method: 'POST',
      body: '{}',
    })
  },
  job<T = unknown>(id: string) {
    return request<JobRecord<T>>(`/api/v1/jobs/${encodeURIComponent(id)}`)
  },
  publish(app: string, type: string, note?: string, force = false, preflightJobId?: string) {
    return request<PublishResult>(`${base(app)}/documents/${type}/publish`, {
      method: 'POST',
      body: JSON.stringify({ note: note ?? null, force, preflightJobId: preflightJobId ?? null }),
    })
  },
  exportsVerify() {
    return request<{ checked: number; issues: ExportIssue[] }>('/api/v1/exports/verify')
  },
  exportsReconcile() {
    return request<{ fixed: ExportIssue[] }>('/api/v1/exports/reconcile', { method: 'POST', body: '{}' })
  },
  rollback(app: string, type: string, revision: number) {
    return request<PublishResult>(`${base(app)}/documents/${type}/rollback/${revision}`, {
      method: 'POST',
      body: '{}',
    })
  },
  retryExport(app: string, type: string) {
    return request<{ status: 'ok' | 'failed'; message?: string }>(`${base(app)}/documents/${type}/export`, {
      method: 'POST',
      body: '{}',
    })
  },
  audit(limit = 100, app?: string) {
    const query = new URLSearchParams({ limit: String(limit) })
    if (app) query.set('app', app)
    return request<AuditEntry[]>(`/api/v1/audit?${query.toString()}`)
  },
}
