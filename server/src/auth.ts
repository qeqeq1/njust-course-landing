import { createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto'
import type { Db } from './db.js'

export interface AuthSettings {
  username: string
  password: string
  token: string
  cookieSecure: boolean
}

export function extractBearer(header: string | undefined): string | null {
  if (!header) return null
  const matched = /^Bearer\s+(.+)$/i.exec(header.trim())
  return matched?.[1] ?? null
}

export function tokenMatches(provided: string | null, expected: string): boolean {
  if (!provided || !expected) return false
  const left = Buffer.from(provided)
  const right = Buffer.from(expected)
  if (left.length !== right.length) return false
  return timingSafeEqual(left, right)
}

export interface SessionRecord {
  username: string
  expiresAt: string
}

const SESSION_DAYS = 7

function sessionId(token: string): string {
  return createHash('sha256').update(token).digest('hex')
}

export function createSession(
  db: Db,
  input: { username: string; ip?: string | null; ua?: string | null },
): { token: string; expiresAt: string } {
  const token = randomBytes(32).toString('hex')
  const now = new Date()
  const expires = new Date(now.getTime() + SESSION_DAYS * 24 * 60 * 60 * 1000)

  db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(now.toISOString())
  db.prepare(
    'INSERT INTO sessions (id, username, created_at, expires_at, ip, ua) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(
    sessionId(token),
    input.username,
    now.toISOString(),
    expires.toISOString(),
    input.ip ?? null,
    input.ua ?? null,
  )

  return { token, expiresAt: expires.toISOString() }
}

export function findSession(db: Db, token: string | null): SessionRecord | null {
  if (!token) return null
  const row = db.prepare('SELECT username, expires_at FROM sessions WHERE id = ?').get(sessionId(token)) as
    | { username: string; expires_at: string }
    | undefined
  if (!row) return null
  if (new Date(row.expires_at).getTime() < Date.now()) {
    db.prepare('DELETE FROM sessions WHERE id = ?').run(sessionId(token))
    return null
  }
  return { username: row.username, expiresAt: row.expires_at }
}

export function deleteSession(db: Db, token: string | null): void {
  if (!token) return
  db.prepare('DELETE FROM sessions WHERE id = ?').run(sessionId(token))
}

export function readCookie(header: string | undefined, name: string): string | null {
  if (!header) return null
  for (const part of header.split(';')) {
    const [key, ...rest] = part.trim().split('=')
    if (key === name) return decodeURIComponent(rest.join('='))
  }
  return null
}

export function sessionCookie(token: string, secure: boolean): string {
  const flags = ['Path=/', 'HttpOnly', 'SameSite=Lax', `Max-Age=${SESSION_DAYS * 24 * 60 * 60}`]
  if (secure) flags.push('Secure')
  return `sid=${token}; ${flags.join('; ')}`
}

export function clearSessionCookie(secure: boolean): string {
  const flags = ['Path=/', 'HttpOnly', 'SameSite=Lax', 'Max-Age=0']
  if (secure) flags.push('Secure')
  return `sid=; ${flags.join('; ')}`
}

interface Attempt {
  count: number
  resetAt: number
}

// 简单的内存限流，只用于登录失败；进程重启后清零。
export class FailureLimiter {
  private readonly attempts = new Map<string, Attempt>()

  constructor(
    private readonly limit = 5,
    private readonly windowMs = 10 * 60 * 1000,
  ) {}

  isBlocked(key: string, now = Date.now()): boolean {
    const entry = this.attempts.get(key)
    if (!entry) return false
    if (entry.resetAt <= now) {
      this.attempts.delete(key)
      return false
    }
    return entry.count >= this.limit
  }

  fail(key: string, now = Date.now()): void {
    const entry = this.attempts.get(key)
    if (!entry || entry.resetAt <= now) {
      this.attempts.set(key, { count: 1, resetAt: now + this.windowMs })
      return
    }
    entry.count += 1
  }

  succeed(key: string): void {
    this.attempts.delete(key)
  }
}

// ── 账号存储 ────────────────────────────────

export function hashPassword(password: string): string {
  const salt = randomBytes(16).toString('hex')
  const hash = scryptSync(password, salt, 32).toString('hex')
  return `${salt}:${hash}`
}

export function verifyStoredPassword(input: string, stored: string): boolean {
  const [salt, hash] = stored.split(':')
  if (!salt || !hash) return false
  const candidate = scryptSync(input, salt, 32)
  const expected = Buffer.from(hash, 'hex')
  if (candidate.length !== expected.length) return false
  return timingSafeEqual(candidate, expected)
}

export interface UserRecord {
  username: string
  passwordHash: string
}

export function findUser(db: Db, username: string): UserRecord | null {
  const row = db.prepare('SELECT username, password_hash FROM users WHERE username = ?').get(username) as
    | { username: string; password_hash: string }
    | undefined
  return row ? { username: row.username, passwordHash: row.password_hash } : null
}

export function countUsers(db: Db): number {
  const row = db.prepare('SELECT COUNT(*) AS count FROM users').get() as { count: number }
  return row.count
}

// 首次启动用环境变量初始化账号；之后以数据库为准。
export function ensureAdminUser(db: Db, username: string, password: string): void {
  if (!username || !password) return
  if (countUsers(db) > 0) return
  const now = new Date().toISOString()
  db.prepare('INSERT INTO users (username, password_hash, created_at, updated_at) VALUES (?, ?, ?, ?)').run(
    username,
    hashPassword(password),
    now,
    now,
  )
}

export function updateUser(
  db: Db,
  currentUsername: string,
  input: { username?: string; password?: string },
): void {
  const now = new Date().toISOString()
  const current = findUser(db, currentUsername)
  if (!current) throw new Error('账号不存在')

  if (input.password) {
    db.prepare('UPDATE users SET password_hash = ?, updated_at = ? WHERE username = ?').run(
      hashPassword(input.password),
      now,
      currentUsername,
    )
  }

  if (input.username && input.username !== currentUsername) {
    db.prepare('UPDATE users SET username = ?, updated_at = ? WHERE username = ?').run(
      input.username,
      now,
      currentUsername,
    )
  }
}

export function deleteAllSessions(db: Db): void {
  db.prepare('DELETE FROM sessions').run()
}
