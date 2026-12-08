import { config } from '../config.js'
import { openDb } from '../db.js'
import { backupNow } from '../backup.js'

const db = openDb(config.dbPath)
const result = backupNow(db, config.backupDir, config.backupKeep)

console.log(`备份完成 ${result.file}`)
console.log(`大小 ${(result.size / 1024 / 1024).toFixed(2)} MB`)
if (result.removed.length > 0) console.log(`清理旧备份 ${result.removed.join(', ')}`)
