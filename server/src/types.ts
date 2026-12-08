export type ContentType = string

export interface DocumentRecord {
  type: ContentType
  revision: number
  body: unknown
  updatedAt: string
  updatedBy: string
}

export interface DraftRecord {
  type: ContentType
  body: unknown
  baseRevision: number
  updatedAt: string
  updatedBy: string
}

export interface RevisionRecord {
  type: ContentType
  revision: number
  body: unknown
  note: string | null
  createdAt: string
  createdBy: string
}

export interface ValidationIssue {
  path: string
  message: string
}

export interface PreflightCheck {
  name: string
  status: 'ok' | 'failed' | 'skipped'
  detail: string
}

export interface PreflightReport {
  valid: boolean
  validation: ValidationIssue[]
  issues: ValidationIssue[]
  checks: PreflightCheck[]
  bodyHash: string
}
