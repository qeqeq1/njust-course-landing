import fs from 'node:fs'
import path from 'node:path'

type Level = 'info' | 'warn' | 'error'

let logDir = ''
let retentionDays = 14

function localDate(offsetDays = 0): string {
  const date = new Date(Date.now() + offsetDays * 24 * 60 * 60 * 1000)
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

function prune(): void {
  if (!logDir) return
  const cutoff = localDate(-retentionDays)
  for (const name of fs.readdirSync(logDir)) {
    const match = /^app-(\d{4}-\d{2}-\d{2})\.log$/.exec(name)
    const date = match?.[1]
    if (!date) continue
    if (date < cutoff) {
      try {
        fs.unlinkSync(path.join(logDir, name))
      } catch {
        // 删除失败不影响写入
      }
    }
  }
}

export function initLogger(dir: string, keepDays = 14): void {
  logDir = dir
  retentionDays = Math.max(1, keepDays)
  fs.mkdirSync(logDir, { recursive: true })
  prune()
}

function write(level: Level, message: string, fields?: Record<string, unknown>): void {
  const line = JSON.stringify({
    ts: new Date().toISOString(),
    level,
    message,
    ...(fields ?? {}),
  })

  const console_ = level === 'error' ? console.error : level === 'warn' ? console.warn : console.log
  console_(`[content] ${message}`, fields ?? '')

  if (!logDir) return
  try {
    fs.appendFileSync(path.join(logDir, `app-${localDate()}.log`), `${line}\n`, 'utf8')
    // 跨天时顺手清理过期文件，避免必须重启才轮转。
    prune()
  } catch {
    // 磁盘不可写时退化为仅标准输出
  }
}

export const logger = {
  info: (message: string, fields?: Record<string, unknown>) => write('info', message, fields),
  warn: (message: string, fields?: Record<string, unknown>) => write('warn', message, fields),
  error: (message: string, fields?: Record<string, unknown>) => write('error', message, fields),
}
