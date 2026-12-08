import fs from 'node:fs'
import path from 'node:path'
import type { Db } from './db.js'

export interface BackupResult {
  file: string
  size: number
  removed: string[]
}

function stamp(): string {
  const now = new Date()
  const pad = (value: number): string => String(value).padStart(2, '0')
  return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
}

// VACUUM INTO 生成一致性副本，比直接复制 -wal 文件安全。
export function backupNow(db: Db, dir: string, keep = 14): BackupResult {
  fs.mkdirSync(dir, { recursive: true })
  const file = path.join(dir, `content-${stamp()}.db`)
  if (fs.existsSync(file)) fs.unlinkSync(file)

  db.exec(`VACUUM INTO '${file.replace(/'/g, "''")}'`)
  const size = fs.statSync(file).size

  const removed: string[] = []
  const existing = fs
    .readdirSync(dir)
    .filter((name) => /^content-\d{8}-\d{6}\.db$/.test(name))
    .sort()
  while (existing.length > Math.max(1, keep)) {
    const oldest = existing.shift()!
    try {
      fs.unlinkSync(path.join(dir, oldest))
      removed.push(oldest)
    } catch {
      // 忽略删除失败
    }
  }

  return { file, size, removed }
}
