import { config } from '../config.js'
import { openDb } from '../db.js'
import { reconcileExports, verifyAllExports } from '../reconcile.js'

// 检查数据库与导出文件是否一致，--fix 时按数据库重写。
const fix = process.argv.includes('--fix')
const db = openDb(config.dbPath)
const { checked, issues } = verifyAllExports(db, config.exportDir)

console.log(`检查 ${checked} 份内容，${issues.length} 处不一致`)

for (const issue of issues) {
  console.log(`  ${issue.status.padEnd(7)} ${issue.appId}/${issue.type}  ${issue.file}`)
}

if (fix && issues.length > 0) {
  const fixed = reconcileExports(db, config.exportDir)
  console.log(`已重写 ${fixed.length} 个文件`)
}
