import fs from 'node:fs'
import { serve } from '@hono/node-server'
import { config } from './config.js'
import { openDb } from './db.js'
import { createApp } from './api.js'
import { ensureAdminUser } from './auth.js'
import { runAllReleaseChecks } from './releaseCheck.js'
import { backupNow } from './backup.js'
import { reconcileExports, verifyAllExports } from './reconcile.js'
import { initLogger, logger } from './logger.js'
import { writeAudit } from './repos/audit.js'

fs.mkdirSync(config.exportDir, { recursive: true })
fs.mkdirSync(config.backupDir, { recursive: true })
initLogger(config.logDir, config.logRetentionDays)

if (!config.adminToken) {
  logger.warn('未配置 ADMIN_TOKEN，命令行写接口将返回 401')
}
if (!config.adminPassword) {
  logger.warn('未配置 ADMIN_PASSWORD，首次启动无法初始化管理员账号')
}

const db = openDb(config.dbPath)
ensureAdminUser(db, config.adminUsername, config.adminPassword)
const app = createApp({ db, config })

serve({ fetch: app.fetch, port: config.port, hostname: config.host }, (info) => {
  logger.info('服务已启动', { host: config.host, port: info.port, dataDir: config.dataDir })
})

// 导出对账：数据库是事实源，启动时发现文件缺失或被手工改过就重写。
setTimeout(() => {
  try {
    const { checked, issues } = verifyAllExports(db, config.exportDir)
    if (issues.length === 0) {
      logger.info('导出对账通过', { checked })
      return
    }
    const fixed = reconcileExports(db, config.exportDir)
    logger.warn('导出文件与数据库不一致，已重写', {
      checked,
      fixed: fixed.length,
      types: fixed.map((item) => `${item.appId}/${item.type}:${item.status}`),
    })
    writeAudit(db, {
      actor: 'system',
      action: 'export.reconcile',
      diff: JSON.stringify(fixed.map((item) => ({ app: item.appId, type: item.type, status: item.status }))),
    })
  } catch (error) {
    logger.error('导出对账失败', { error: error instanceof Error ? error.message : String(error) })
  }
}, 4000)

// 自动备份：默认每天一次，保留最近 14 份。BACKUP=off 关闭。
const backupHours = Number(process.env.BACKUP_INTERVAL_HOURS ?? '24')
if (process.env.BACKUP !== 'off' && backupHours > 0) {
  const runBackup = () => {
    try {
      const result = backupNow(db, config.backupDir, config.backupKeep)
      logger.info('数据库备份完成', { file: result.file, size: result.size, removed: result.removed })
      writeAudit(db, {
        actor: 'system',
        action: 'db.backup',
        diff: JSON.stringify({ file: result.file, size: result.size, removed: result.removed }),
      })
    } catch (error) {
      logger.error('数据库备份失败', { error: error instanceof Error ? error.message : String(error) })
    }
  }
  setTimeout(runBackup, 15000)
  setInterval(runBackup, backupHours * 60 * 60 * 1000)
  logger.info('自动备份已启用', { hours: backupHours, keep: config.backupKeep })
}

// 定时自动预检：默认 15 分钟一次，RELEASE_CHECK=off 可关闭。
const intervalMinutes = Number(process.env.RELEASE_CHECK_INTERVAL_MIN ?? '15')
if (process.env.RELEASE_CHECK !== 'off' && intervalMinutes > 0) {
  let checking = false
  const run = async () => {
    if (checking) return
    checking = true
    try {
      await runAllReleaseChecks(db, config)
    } catch (error) {
      logger.error('定时发版检查失败', { error: error instanceof Error ? error.message : String(error) })
    } finally {
      checking = false
    }
  }
  setTimeout(() => {
    void run()
  }, 8000)
  setInterval(() => {
    void run()
  }, intervalMinutes * 60 * 1000)
  logger.info('定时发版检查已启用', { minutes: intervalMinutes })
}

process.on('unhandledRejection', (reason) => {
  logger.error('未处理的 Promise 拒绝', { reason: reason instanceof Error ? reason.message : String(reason) })
})
