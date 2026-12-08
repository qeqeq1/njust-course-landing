import { config } from '../config.js'
import { openDb } from '../db.js'
import { serializeDocument } from '../serialize.js'
import { writeExport } from '../exportFiles.js'
import { getDocument } from '../repos/content.js'
import { listApps, listTypes } from '../repos/apps.js'
import { DEFAULT_APP_ID } from '../seedTypes.js'

// 默认只导出默认应用；--all 导出全部应用，目录结构与 CDN 一致：
// 默认应用 <type>.json，其余应用 <app>/<type>.json。
const all = process.argv.includes('--all')
const db = openDb(config.dbPath)
const apps = listApps(db).filter((item) => all || item.id === DEFAULT_APP_ID)

if (!all) {
  console.log('只导出默认应用，加 --all 可导出全部应用')
}

let count = 0

for (const app of apps) {
  for (const def of listTypes(db, app.id)) {
    const document = getDocument(db, app.id, def.type)
    if (!document) {
      console.log(`skip     ${app.id}/${def.type}（未发布）`)
      continue
    }
    const target = writeExport(config.exportDir, def.type, serializeDocument(document.body), app.id)
    const relative = target.slice(config.exportDir.length + 1).replaceAll('\\', '/')
    console.log(`exported ${relative} r${document.revision}`)
    count += 1
  }
}

console.log(`共导出 ${count} 个文件到 ${config.exportDir}`)
