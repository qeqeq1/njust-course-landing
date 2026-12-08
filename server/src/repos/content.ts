import type { Db } from '../db.js'
import type { DocumentRecord, DraftRecord, RevisionRecord } from '../types.js'
import { conflict } from '../errors.js'
import { summarizeDiff, type DiffSummary } from '../diff.js'
import { writeAudit } from './audit.js'

interface DocumentRow {
  app_id: string
  type: string
  revision: number
  body: string
  updated_at: string
  updated_by: string
}

interface DraftRow {
  app_id: string
  type: string
  body: string
  base_revision: number
  updated_at: string
  updated_by: string
}

interface RevisionRow {
  app_id: string
  type: string
  revision: number
  body: string
  note: string | null
  created_at: string
  created_by: string
}

function parseBody<T>(text: string): T {
  return JSON.parse(text) as T
}

function toDocument(row: DocumentRow): DocumentRecord {
  return {
    type: row.type,
    revision: row.revision,
    body: parseBody(row.body),
    updatedAt: row.updated_at,
    updatedBy: row.updated_by,
  }
}

export function getDocument(db: Db, appId: string, type: string): DocumentRecord | null {
  const row = db
    .prepare('SELECT * FROM documents WHERE app_id = ? AND type = ?')
    .get(appId, type) as DocumentRow | undefined
  return row ? toDocument(row) : null
}

export interface DocumentSummary {
  type: string
  revision: number
  updatedAt: string
  hasDraft: boolean
}

export function listDocuments(db: Db, appId: string): DocumentSummary[] {
  const rows = db
    .prepare(
      `SELECT d.type, d.revision, d.updated_at,
              EXISTS(SELECT 1 FROM drafts dr WHERE dr.app_id = d.app_id AND dr.type = d.type) AS has_draft
       FROM documents d
       WHERE d.app_id = ?
       ORDER BY d.type`,
    )
    .all(appId) as Array<{ type: string; revision: number; updated_at: string; has_draft: number }>

  return rows.map((row) => ({
    type: row.type,
    revision: row.revision,
    updatedAt: row.updated_at,
    hasDraft: row.has_draft === 1,
  }))
}

export function getDraft(db: Db, appId: string, type: string): DraftRecord | null {
  const row = db
    .prepare('SELECT * FROM drafts WHERE app_id = ? AND type = ?')
    .get(appId, type) as DraftRow | undefined
  if (!row) return null
  return {
    type: row.type,
    body: parseBody(row.body),
    baseRevision: row.base_revision,
    updatedAt: row.updated_at,
    updatedBy: row.updated_by,
  }
}

export interface SaveDraftInput {
  appId: string
  type: string
  body: unknown
  baseRevision: number
  actor: string
}

export function saveDraft(db: Db, input: SaveDraftInput): DraftRecord {
  const current = getDocument(db, input.appId, input.type)
  const currentRevision = current?.revision ?? 0

  if (input.baseRevision !== currentRevision) {
    throw conflict(`内容已被更新，当前版本为 ${currentRevision}，请刷新后重试`)
  }

  const now = new Date().toISOString()
  const body = JSON.stringify(input.body)

  db.prepare(
    `INSERT INTO drafts (app_id, type, body, base_revision, updated_at, updated_by)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(app_id, type) DO UPDATE SET
       body = excluded.body,
       base_revision = excluded.base_revision,
       updated_at = excluded.updated_at,
       updated_by = excluded.updated_by`,
  ).run(input.appId, input.type, body, input.baseRevision, now, input.actor)

  return {
    type: input.type,
    body: input.body,
    baseRevision: input.baseRevision,
    updatedAt: now,
    updatedBy: input.actor,
  }
}

export function deleteDraft(db: Db, appId: string, type: string): boolean {
  return db.prepare('DELETE FROM drafts WHERE app_id = ? AND type = ?').run(appId, type).changes > 0
}

export interface PublishInput {
  appId: string
  type: string
  body: unknown
  note?: string | null
  actor: string
  ip?: string | null
  ua?: string | null
  forced?: boolean
}

export interface PublishResult {
  revision: number
  previousRevision: number | null
  diff: DiffSummary
}

export function publishDocument(db: Db, input: PublishInput): PublishResult {
  const current = getDocument(db, input.appId, input.type)
  const previousRevision = current?.revision ?? null
  const revision = (previousRevision ?? 0) + 1
  const diff = summarizeDiff(current?.body, input.body)
  const now = new Date().toISOString()
  const body = JSON.stringify(input.body)

  const run = db.transaction(() => {
    db.prepare(
      `INSERT INTO revisions (app_id, type, revision, body, note, created_at, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run(input.appId, input.type, revision, body, input.note ?? null, now, input.actor)

    db.prepare(
      `INSERT INTO documents (app_id, type, revision, body, updated_at, updated_by)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(app_id, type) DO UPDATE SET
         revision = excluded.revision,
         body = excluded.body,
         updated_at = excluded.updated_at,
         updated_by = excluded.updated_by`,
    ).run(input.appId, input.type, revision, body, now, input.actor)

    db.prepare('DELETE FROM drafts WHERE app_id = ? AND type = ?').run(input.appId, input.type)

    writeAudit(db, {
      actor: input.actor,
      action: input.forced ? 'publish_forced' : 'publish',
      appId: input.appId,
      type: input.type,
      diff: JSON.stringify(diff),
      ip: input.ip,
      ua: input.ua,
    })
  })

  run()
  return { revision, previousRevision, diff }
}

export function getRevision(db: Db, appId: string, type: string, revision: number): RevisionRecord | null {
  const row = db
    .prepare('SELECT * FROM revisions WHERE app_id = ? AND type = ? AND revision = ?')
    .get(appId, type, revision) as RevisionRow | undefined

  if (!row) return null
  return {
    type: row.type,
    revision: row.revision,
    body: parseBody(row.body),
    note: row.note,
    createdAt: row.created_at,
    createdBy: row.created_by,
  }
}

export function listRevisions(db: Db, appId: string, type: string, limit = 20): RevisionRecord[] {
  const rows = db
    .prepare('SELECT * FROM revisions WHERE app_id = ? AND type = ? ORDER BY revision DESC LIMIT ?')
    .all(appId, type, limit) as RevisionRow[]

  return rows.map((row) => ({
    type: row.type,
    revision: row.revision,
    body: parseBody(row.body),
    note: row.note,
    createdAt: row.created_at,
    createdBy: row.created_by,
  }))
}
