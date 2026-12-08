import type { Db } from '../db.js'

export interface TypeStat {
  type: string
  count: number
  notModified: number
  lastAt: string | null
}

export interface DayStat {
  date: string
  count: number
}

export interface ContentStats {
  days: number
  types: TypeStat[]
  daily: DayStat[]
  total: number
}

function today(): string {
  return new Date().toISOString().slice(0, 10)
}

// 源站计数：只统计到达源站的请求，CDN 命中不会经过这里。
export function recordFetch(db: Db, appId: string, type: string, notModified: boolean): void {
  const now = new Date().toISOString()
  db.prepare(
    `INSERT INTO fetch_daily (app_id, type, date, count, not_modified, last_at)
     VALUES (?, ?, ?, 1, ?, ?)
     ON CONFLICT(app_id, type, date) DO UPDATE SET
       count = count + 1,
       not_modified = not_modified + excluded.not_modified,
       last_at = excluded.last_at`,
  ).run(appId, type, today(), notModified ? 1 : 0, now)
}

export function contentStats(db: Db, appId: string, days: number): ContentStats {
  const since = new Date(Date.now() - (days - 1) * 24 * 60 * 60 * 1000).toISOString().slice(0, 10)

  const types = db
    .prepare(
      `SELECT type, SUM(count) AS count, SUM(not_modified) AS not_modified, MAX(last_at) AS last_at
       FROM fetch_daily
       WHERE app_id = ? AND date >= ?
       GROUP BY type
       ORDER BY count DESC`,
    )
    .all(appId, since) as Array<{ type: string; count: number; not_modified: number; last_at: string | null }>

  const daily = db
    .prepare(
      `SELECT date, SUM(count) AS count
       FROM fetch_daily
       WHERE app_id = ? AND date >= ?
       GROUP BY date
       ORDER BY date`,
    )
    .all(appId, since) as DayStat[]

  return {
    days,
    types: types.map((row) => ({
      type: row.type,
      count: row.count,
      notModified: row.not_modified,
      lastAt: row.last_at,
    })),
    daily,
    total: types.reduce((sum, row) => sum + row.count, 0),
  }
}
