import 'dotenv/config'
import path from 'node:path'

function env(name: string, fallback = ''): string {
  const value = process.env[name]
  return value === undefined || value === '' ? fallback : value
}

const dataDir = path.resolve(env('DATA_DIR', './data'))

export const config = {
  adminToken: env('ADMIN_TOKEN'),
  adminUsername: env('ADMIN_USERNAME', 'admin'),
  adminPassword: env('ADMIN_PASSWORD'),
  cookieSecure: env('COOKIE_SECURE', 'auto') === 'on' || (env('COOKIE_SECURE', 'auto') === 'auto' && process.env.NODE_ENV === 'production'),
  dataDir,
  dbPath: path.join(dataDir, 'content.db'),
  exportDir: path.join(dataDir, 'export'),
  backupDir: path.join(dataDir, 'backups'),
  logDir: path.join(dataDir, 'logs'),
  logRetentionDays: Number(env('LOG_RETENTION_DAYS', '14')),
  backupKeep: Number(env('BACKUP_KEEP', '14')),
  port: Number(env('PORT', '8787')),
  host: env('HOST', '0.0.0.0'),
  publicBaseUrl: env('PUBLIC_BASE_URL', 'https://course-cdn.njust.store/NJUSTSchedule').replace(/\/+$/, ''),
  publicLatestUrl: env('PUBLIC_LATEST_URL', 'https://course-cdn.njust.store/latest.json'),
  github: {
    repo: env('GITHUB_REPO', 'simpleClover/NJUSTSchedule'),
    token: env('GITHUB_TOKEN'),
  },
  preflight: env('PREFLIGHT', 'on') !== 'off',
  importBaseUrl: env('IMPORT_BASE_URL', 'https://course-cdn.njust.store/NJUSTSchedule').replace(/\/+$/, ''),
  importLatestUrl: env('IMPORT_LATEST_URL', 'https://course-cdn.njust.store/latest.json'),
  esa: {
    siteId: env('ESA_SITE_ID'),
    accessKeyId: env('ESA_ACCESS_KEY_ID'),
    accessKeySecret: env('ESA_ACCESS_KEY_SECRET'),
    endpoint: env('ESA_ENDPOINT', 'esa.cn-hangzhou.aliyuncs.com'),
  },
} as const

export type AppConfig = typeof config
