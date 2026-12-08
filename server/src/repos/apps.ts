import type { Db } from '../db.js'
import type { FieldNode } from '../fields.js'
import { conflict, notFound } from '../errors.js'

export type ReleaseSource = 'github' | 'self'

export interface AppRecord {
  id: string
  name: string
  description: string | null
  createdAt: string
  typeCount?: number
  releaseSource: ReleaseSource
  githubRepo: string | null
  mirrorTemplate: string | null
  githubProxyTemplate: string | null
  verifyGithubDownload: boolean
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

interface AppRow {
  id: string
  name: string
  description: string | null
  created_at: string
  type_count?: number
  release_source: string
  github_repo: string | null
  mirror_template: string | null
  github_proxy_template: string | null
  verify_github_download: number
}

interface TypeRow {
  app_id: string
  type: string
  label: string
  description: string | null
  fields: string
  builtin: number
  updated_at: string
}

const appSlug = /^[a-z0-9][a-z0-9-]{1,39}$/
const typeSlug = /^[a-z][a-z0-9_]{1,39}$/

function toApp(row: AppRow): AppRecord {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    createdAt: row.created_at,
    typeCount: row.type_count,
    releaseSource: row.release_source === 'self' ? 'self' : 'github',
    githubRepo: row.github_repo ?? null,
    mirrorTemplate: row.mirror_template ?? null,
    githubProxyTemplate: row.github_proxy_template ?? null,
    verifyGithubDownload: row.verify_github_download === 1,
  }
}

function toType(row: TypeRow): TypeDef {
  return {
    appId: row.app_id,
    type: row.type,
    label: row.label,
    description: row.description,
    fields: JSON.parse(row.fields) as FieldNode[],
    builtin: row.builtin === 1,
    updatedAt: row.updated_at,
  }
}

export function listApps(db: Db): AppRecord[] {
  const rows = db
    .prepare(
      `SELECT a.*, (SELECT COUNT(*) FROM type_defs t WHERE t.app_id = a.id) AS type_count
       FROM apps a ORDER BY a.created_at`,
    )
    .all() as AppRow[]
  return rows.map(toApp)
}

export function getApp(db: Db, id: string): AppRecord | null {
  const row = db
    .prepare(
      `SELECT a.*, (SELECT COUNT(*) FROM type_defs t WHERE t.app_id = a.id) AS type_count
       FROM apps a WHERE a.id = ?`,
    )
    .get(id) as AppRow | undefined
  return row ? toApp(row) : null
}

export function createApp(
  db: Db,
  input: {
    id: string
    name: string
    description?: string
    releaseSource?: ReleaseSource
    githubRepo?: string | null
    mirrorTemplate?: string | null
    githubProxyTemplate?: string | null
    verifyGithubDownload?: boolean
  },
): AppRecord {
  if (!appSlug.test(input.id)) {
    throw conflict('应用标识只能包含小写字母、数字与连字符，长度 2 到 40')
  }
  if (!input.name.trim() || input.name.trim().length > 60) {
    throw conflict('应用名称不能为空，且不超过 60 个字符')
  }
  if (getApp(db, input.id)) throw conflict('应用标识已存在')

  const now = new Date().toISOString()
  db.prepare(
    'INSERT INTO apps (id, name, description, created_at, release_source, github_repo, mirror_template, github_proxy_template, verify_github_download) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
  ).run(
    input.id,
    input.name,
    input.description ?? null,
    now,
    input.releaseSource ?? 'github',
    input.githubRepo ?? null,
    input.mirrorTemplate ?? null,
    input.githubProxyTemplate ?? null,
    input.verifyGithubDownload ? 1 : 0,
  )
  return {
    id: input.id,
    name: input.name,
    description: input.description ?? null,
    createdAt: now,
    typeCount: 0,
    releaseSource: input.releaseSource ?? 'github',
    githubRepo: input.githubRepo ?? null,
    mirrorTemplate: input.mirrorTemplate ?? null,
    githubProxyTemplate: input.githubProxyTemplate ?? null,
    verifyGithubDownload: input.verifyGithubDownload ?? false,
  }
}

export function updateApp(
  db: Db,
  id: string,
  input: {
    name?: string
    description?: string | null
    releaseSource?: ReleaseSource
    githubRepo?: string | null
    mirrorTemplate?: string | null
    githubProxyTemplate?: string | null
    verifyGithubDownload?: boolean
  },
): AppRecord {
  const current = getApp(db, id)
  if (!current) throw notFound('应用不存在')

  db.prepare(
    `UPDATE apps SET name = ?, description = ?, release_source = ?, github_repo = ?,
       mirror_template = ?, github_proxy_template = ?, verify_github_download = ?
     WHERE id = ?`,
  ).run(
    input.name ?? current.name,
    input.description === undefined ? current.description : input.description,
    input.releaseSource ?? current.releaseSource,
    input.githubRepo === undefined ? current.githubRepo : input.githubRepo,
    input.mirrorTemplate === undefined ? current.mirrorTemplate : input.mirrorTemplate,
    input.githubProxyTemplate === undefined ? current.githubProxyTemplate : input.githubProxyTemplate,
    input.verifyGithubDownload === undefined ? (current.verifyGithubDownload ? 1 : 0) : input.verifyGithubDownload ? 1 : 0,
    id,
  )

  return getApp(db, id)!
}

export function listTypes(db: Db, appId: string): TypeDef[] {
  const rows = db
    .prepare('SELECT * FROM type_defs WHERE app_id = ? ORDER BY builtin DESC, rowid')
    .all(appId) as TypeRow[]
  return rows.map(toType)
}

export function getType(db: Db, appId: string, type: string): TypeDef | null {
  const row = db.prepare('SELECT * FROM type_defs WHERE app_id = ? AND type = ?').get(appId, type) as
    | TypeRow
    | undefined
  return row ? toType(row) : null
}

export function createType(
  db: Db,
  input: { appId: string; type: string; label: string; description?: string; fields: FieldNode[] },
): TypeDef {
  if (!typeSlug.test(input.type)) {
    throw conflict('类型标识只能包含小写字母、数字与下划线，长度 2 到 40')
  }
  if (getType(db, input.appId, input.type)) throw conflict('该类型已存在')
  if (!getApp(db, input.appId)) throw notFound('应用不存在')

  const now = new Date().toISOString()
  db.prepare(
    `INSERT INTO type_defs (app_id, type, label, description, fields, builtin, updated_at)
     VALUES (?, ?, ?, ?, ?, 0, ?)`,
  ).run(input.appId, input.type, input.label, input.description ?? null, JSON.stringify(input.fields), now)

  return {
    appId: input.appId,
    type: input.type,
    label: input.label,
    description: input.description ?? null,
    fields: input.fields,
    builtin: false,
    updatedAt: now,
  }
}

export function updateType(
  db: Db,
  appId: string,
  type: string,
  input: { label?: string; description?: string | null; fields?: FieldNode[] },
): TypeDef {
  const current = getType(db, appId, type)
  if (!current) throw notFound('类型不存在')

  const now = new Date().toISOString()
  db.prepare(
    'UPDATE type_defs SET label = ?, description = ?, fields = ?, updated_at = ? WHERE app_id = ? AND type = ?',
  ).run(
    input.label ?? current.label,
    input.description === undefined ? current.description : input.description,
    JSON.stringify(input.fields ?? current.fields),
    now,
    appId,
    type,
  )

  return getType(db, appId, type)!
}

export function deleteType(db: Db, appId: string, type: string): void {
  const current = getType(db, appId, type)
  if (!current) throw notFound('类型不存在')
  if (current.builtin) throw conflict('内置类型不能删除')

  const document = db
    .prepare('SELECT 1 FROM documents WHERE app_id = ? AND type = ?')
    .get(appId, type)
  if (document) throw conflict('该类型下已有发布内容，不能删除')

  db.prepare('DELETE FROM type_defs WHERE app_id = ? AND type = ?').run(appId, type)
  db.prepare('DELETE FROM drafts WHERE app_id = ? AND type = ?').run(appId, type)
}
