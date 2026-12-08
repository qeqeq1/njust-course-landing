import type { FieldNode } from './config'

export interface AppTypeSummary {
  type: string
  label: string
  builtin: boolean
}

export interface AppRecord {
  id: string
  name: string
  description: string | null
  createdAt: string
  typeCount?: number
  releaseSource: 'github' | 'self'
  githubRepo: string | null
  mirrorTemplate: string | null
  githubProxyTemplate: string | null
  verifyGithubDownload: boolean
  types: AppTypeSummary[]
}

export interface TypeDef {
  appId: string
  type: string
  label: string
  description: string | null
  fields: FieldNode[]
  builtin: boolean
  updatedAt: string
}

export interface DocumentRecord {
  type: string
  revision: number
  body: unknown
  updatedAt: string
  updatedBy: string
}

export interface DraftRecord {
  type: string
  body: unknown
  baseRevision: number
  updatedAt: string
  updatedBy: string
}

export interface RevisionDetail {
  type: string
  revision: number
  body: unknown
  note: string | null
  createdAt: string
  createdBy: string
}

export interface RevisionMeta {
  revision: number
  note: string | null
  createdAt: string
  createdBy: string
}

export interface DocumentDetail {
  type: string
  label: string
  fields: FieldNode[]
  builtin: boolean
  document: DocumentRecord | null
  draft: DraftRecord | null
  revisions: RevisionMeta[]
}

export interface DocumentSummary {
  type: string
  revision: number
  updatedAt: string
  hasDraft: boolean
}

export interface PreflightCheck {
  name: string
  status: 'ok' | 'failed' | 'skipped'
  detail: string
}

export interface PreflightIssue {
  path: string
  message: string
}

export interface PreflightReport {
  valid: boolean
  validation: PreflightIssue[]
  issues: PreflightIssue[]
  checks: PreflightCheck[]
  bodyHash: string
}

export interface PublishResult {
  revision: number
  previousRevision: number | null
  diff: { added: string[]; removed: string[]; changed: string[] }
  export: { status: 'ok' | 'failed'; message?: string }
  purge: { status: 'queued' | 'skipped' | 'failed'; detail: string; urls: string[] }
  forced?: boolean
  preflight?: PreflightCheck[]
}

export interface AuditEntry {
  id: number
  ts: string
  actor: string
  action: string
  app_id: string | null
  type: string | null
  diff: string | null
  ip: string | null
  ua: string | null
}

export interface ExportIssue {
  appId: string
  type: string
  file: string
  status: 'missing' | 'drift'
  expectedSize: number
  actualSize: number | null
}

export interface JobRecord<T = unknown> {
  id: string
  kind: string
  appId: string
  type: string
  status: 'running' | 'done' | 'failed'
  result: T | null
  error: string | null
  createdAt: string
  finishedAt: string | null
}
