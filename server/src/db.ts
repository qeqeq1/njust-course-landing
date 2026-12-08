import fs from 'node:fs'
import path from 'node:path'
import Database from 'better-sqlite3'
import { DEFAULT_APP_ID, builtinTypes } from './seedTypes.js'

export type Db = Database.Database

const CREATE_APP_TABLES = `
CREATE TABLE IF NOT EXISTS apps (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  description TEXT,
  created_at  TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS type_defs (
  app_id     TEXT NOT NULL,
  type       TEXT NOT NULL,
  label      TEXT NOT NULL,
  description TEXT,
  fields     TEXT NOT NULL,
  builtin    INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (app_id, type)
);
`

const CREATE_CONTENT_TABLES = `
CREATE TABLE IF NOT EXISTS documents (
  app_id     TEXT NOT NULL,
  type       TEXT NOT NULL,
  revision   INTEGER NOT NULL,
  body       TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  updated_by TEXT NOT NULL,
  PRIMARY KEY (app_id, type)
);

CREATE TABLE IF NOT EXISTS drafts (
  app_id        TEXT NOT NULL,
  type          TEXT NOT NULL,
  body          TEXT NOT NULL,
  base_revision INTEGER NOT NULL,
  updated_at    TEXT NOT NULL,
  updated_by    TEXT NOT NULL,
  PRIMARY KEY (app_id, type)
);

CREATE TABLE IF NOT EXISTS revisions (
  app_id     TEXT NOT NULL,
  type       TEXT NOT NULL,
  revision   INTEGER NOT NULL,
  body       TEXT NOT NULL,
  note       TEXT,
  created_at TEXT NOT NULL,
  created_by TEXT NOT NULL,
  PRIMARY KEY (app_id, type, revision)
);
`

const CREATE_SESSION_TABLES = `
CREATE TABLE IF NOT EXISTS sessions (
  id         TEXT PRIMARY KEY,
  username   TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  ip         TEXT,
  ua         TEXT
);

CREATE TABLE IF NOT EXISTS users (
  username      TEXT PRIMARY KEY,
  password_hash TEXT NOT NULL,
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS release_checks (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  app_id     TEXT NOT NULL,
  checked_at TEXT NOT NULL,
  status     TEXT NOT NULL,
  summary    TEXT,
  detail     TEXT
);

CREATE TABLE IF NOT EXISTS fetch_daily (
  app_id       TEXT NOT NULL,
  type         TEXT NOT NULL,
  date         TEXT NOT NULL,
  count        INTEGER NOT NULL DEFAULT 0,
  not_modified INTEGER NOT NULL DEFAULT 0,
  last_at      TEXT,
  PRIMARY KEY (app_id, type, date)
);
`

const CREATE_AUDIT = `
CREATE TABLE IF NOT EXISTS audit (
  id     INTEGER PRIMARY KEY AUTOINCREMENT,
  ts     TEXT NOT NULL,
  actor  TEXT NOT NULL,
  action TEXT NOT NULL,
  type   TEXT,
  app_id TEXT,
  diff   TEXT,
  ip     TEXT,
  ua     TEXT
);
`

export function openDb(file: string): Db {
  if (file !== ':memory:') {
    fs.mkdirSync(path.dirname(file), { recursive: true })
  }

  const db = new Database(file)
  db.pragma('journal_mode = WAL')
  db.pragma('busy_timeout = 5000')
  db.pragma('foreign_keys = ON')
  db.pragma('synchronous = NORMAL')

  db.exec(CREATE_APP_TABLES)
  ensureAppColumns(db)
  db.exec(CREATE_SESSION_TABLES)
  db.exec(CREATE_AUDIT)
  migrateContentTables(db)
  ensureAuditAppColumn(db)
  seedDefaults(db)

  return db
}

function ensureAppColumns(db: Db): void {
  const columns = tableColumns(db, 'apps')
  if (!columns.includes('release_source')) {
    db.exec("ALTER TABLE apps ADD COLUMN release_source TEXT NOT NULL DEFAULT 'github'")
  }
  if (!columns.includes('github_repo')) {
    db.exec('ALTER TABLE apps ADD COLUMN github_repo TEXT')
  }
  if (!columns.includes('mirror_template')) {
    db.exec('ALTER TABLE apps ADD COLUMN mirror_template TEXT')
  }
  if (!columns.includes('github_proxy_template')) {
    db.exec('ALTER TABLE apps ADD COLUMN github_proxy_template TEXT')
  }
  if (!columns.includes('verify_github_download')) {
    db.exec('ALTER TABLE apps ADD COLUMN verify_github_download INTEGER NOT NULL DEFAULT 0')
  }
}

function tableColumns(db: Db, table: string): string[] {
  const rows = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>
  return rows.map((row) => row.name)
}

function migrateContentTables(db: Db): void {
  const columns = tableColumns(db, 'documents')

  if (columns.length === 0) {
    db.exec(CREATE_CONTENT_TABLES)
    db.exec('CREATE INDEX IF NOT EXISTS idx_revisions_app ON revisions(app_id, type, revision DESC)')
    return
  }

  if (!columns.includes('app_id')) {
    const run = db.transaction(() => {
      db.exec('ALTER TABLE documents RENAME TO documents_legacy')
      db.exec('ALTER TABLE drafts RENAME TO drafts_legacy')
      db.exec('ALTER TABLE revisions RENAME TO revisions_legacy')
      db.exec(CREATE_CONTENT_TABLES)

      db.prepare(
        `INSERT INTO documents (app_id, type, revision, body, updated_at, updated_by)
         SELECT ?, type, revision, body, updated_at, updated_by FROM documents_legacy`,
      ).run(DEFAULT_APP_ID)
      db.prepare(
        `INSERT INTO drafts (app_id, type, body, base_revision, updated_at, updated_by)
         SELECT ?, type, body, base_revision, updated_at, updated_by FROM drafts_legacy`,
      ).run(DEFAULT_APP_ID)
      db.prepare(
        `INSERT INTO revisions (app_id, type, revision, body, note, created_at, created_by)
         SELECT ?, type, revision, body, note, created_at, created_by FROM revisions_legacy`,
      ).run(DEFAULT_APP_ID)

      db.exec('DROP TABLE documents_legacy')
      db.exec('DROP TABLE drafts_legacy')
      db.exec('DROP TABLE revisions_legacy')
    })
    run()
  }

  db.exec('CREATE INDEX IF NOT EXISTS idx_revisions_app ON revisions(app_id, type, revision DESC)')
}

function ensureAuditAppColumn(db: Db): void {
  if (!tableColumns(db, 'audit').includes('app_id')) {
    db.exec('ALTER TABLE audit ADD COLUMN app_id TEXT')
  }
}

function seedDefaults(db: Db): void {
  const now = new Date().toISOString()

  db.prepare('INSERT OR IGNORE INTO apps (id, name, description, created_at) VALUES (?, ?, ?, ?)').run(
    DEFAULT_APP_ID,
    '梨课程',
    '南京理工大学课表应用',
    now,
  )

  const insertType = db.prepare(
    `INSERT OR IGNORE INTO type_defs (app_id, type, label, description, fields, builtin, updated_at)
     VALUES (?, ?, ?, ?, ?, 1, ?)`,
  )

  for (const item of builtinTypes) {
    insertType.run(
      DEFAULT_APP_ID,
      item.type,
      item.label,
      item.description,
      JSON.stringify(item.fields),
      now,
    )
  }
}
