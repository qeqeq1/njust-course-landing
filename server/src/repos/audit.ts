import type { Db } from '../db.js'

export interface AuditEntry {
  actor: string
  action: string
  appId?: string | null
  type?: string | null
  diff?: string | null
  ip?: string | null
  ua?: string | null
}

export interface AuditRow {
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

const insertSql = `
  INSERT INTO audit (ts, actor, action, app_id, type, diff, ip, ua)
  VALUES (@ts, @actor, @action, @appId, @type, @diff, @ip, @ua)
`

export function writeAudit(db: Db, entry: AuditEntry): void {
  db.prepare(insertSql).run({
    ts: new Date().toISOString(),
    actor: entry.actor,
    action: entry.action,
    appId: entry.appId ?? null,
    type: entry.type ?? null,
    diff: entry.diff ?? null,
    ip: entry.ip ?? null,
    ua: entry.ua ?? null,
  })
}

export function listAudit(db: Db, limit = 50, appId?: string): AuditRow[] {
  const size = Math.min(Math.max(limit, 1), 200)
  const rows = appId
    ? (db.prepare('SELECT * FROM audit WHERE app_id = ? ORDER BY id DESC LIMIT ?').all(appId, size) as AuditRow[])
    : (db.prepare('SELECT * FROM audit ORDER BY id DESC LIMIT ?').all(size) as AuditRow[])
  return rows
}
