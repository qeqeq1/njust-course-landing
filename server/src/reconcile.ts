import fs from 'node:fs'
import type { Db } from './db.js'
import { serializeDocument } from './serialize.js'
import { exportPath, writeExport } from './exportFiles.js'

export interface ExportIssue {
  appId: string
  type: string
  file: string
  status: 'missing' | 'drift'
  expectedSize: number
  actualSize: number | null
}

interface DocumentRow {
  app_id: string
  type: string
  body: string
}

function readJsonBody(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

/**
 * 逐份对比数据库内容与导出文件。
 * 数据库是事实源，文件缺失或内容不一致都算问题。
 */
export function verifyAllExports(db: Db, dir: string): { checked: number; issues: ExportIssue[] } {
  const rows = db.prepare('SELECT app_id, type, body FROM documents ORDER BY app_id, type').all() as DocumentRow[]
  const issues: ExportIssue[] = []

  for (const row of rows) {
    const expected = serializeDocument(readJsonBody(row.body))
    const file = exportPath(dir, row.app_id, row.type)

    if (!fs.existsSync(file)) {
      issues.push({
        appId: row.app_id,
        type: row.type,
        file,
        status: 'missing',
        expectedSize: Buffer.byteLength(expected),
        actualSize: null,
      })
      continue
    }

    const actual = fs.readFileSync(file, 'utf8')
    if (actual !== expected) {
      issues.push({
        appId: row.app_id,
        type: row.type,
        file,
        status: 'drift',
        expectedSize: Buffer.byteLength(expected),
        actualSize: Buffer.byteLength(actual),
      })
    }
  }

  return { checked: rows.length, issues }
}

/** 把不一致的文件按数据库内容重写，返回被修复的清单。 */
export function reconcileExports(db: Db, dir: string): ExportIssue[] {
  const { issues } = verifyAllExports(db, dir)
  const fixed: ExportIssue[] = []

  for (const issue of issues) {
    const row = db
      .prepare('SELECT body FROM documents WHERE app_id = ? AND type = ?')
      .get(issue.appId, issue.type) as { body: string } | undefined
    if (!row) continue
    writeExport(dir, issue.type, serializeDocument(readJsonBody(row.body)), issue.appId)
    fixed.push(issue)
  }

  return fixed
}
