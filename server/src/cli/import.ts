import { config } from '../config.js'
import { openDb } from '../db.js'
import { validateDocument } from '../validate.js'
import { serializeDocument } from '../serialize.js'
import { writeExport } from '../exportFiles.js'
import { getDocument, publishDocument } from '../repos/content.js'
import { getType } from '../repos/apps.js'
import { DEFAULT_APP_ID, builtinTypes } from '../seedTypes.js'

interface ImportResult {
  type: string
  status: 'imported' | 'skipped' | 'failed'
  detail: string
}

async function fetchJson(url: string): Promise<unknown | null> {
  const response = await fetch(url, { signal: AbortSignal.timeout(15000) })
  if (response.status === 404) return null
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  return response.json()
}

function urlFor(type: string): string {
  return type === 'latest' ? config.importLatestUrl : `${config.importBaseUrl}/${type}.json`
}

async function main(): Promise<void> {
  const force = process.argv.includes('--force')
  const db = openDb(config.dbPath)
  const results: ImportResult[] = []

  for (const seed of builtinTypes) {
    const def = getType(db, DEFAULT_APP_ID, seed.type)
    if (!def) {
      results.push({ type: seed.type, status: 'failed', detail: '类型定义缺失' })
      continue
    }

    try {
      const body = await fetchJson(urlFor(seed.type))
      if (body === null) {
        results.push({ type: seed.type, status: 'skipped', detail: '线上不存在（404）' })
        continue
      }

      const issues = validateDocument(seed.type, body, def.fields, def.builtin)
      if (issues.length > 0) {
        results.push({
          type: seed.type,
          status: 'failed',
          detail: issues.map((issue) => `${issue.path}: ${issue.message}`).join('; '),
        })
        continue
      }

      const existing = getDocument(db, DEFAULT_APP_ID, seed.type)
      if (existing && !force) {
        results.push({ type: seed.type, status: 'skipped', detail: `已存在 r${existing.revision}，加 --force 覆盖` })
        continue
      }

      const result = publishDocument(db, {
        appId: DEFAULT_APP_ID,
        type: seed.type,
        body,
        note: '导入线上内容',
        actor: 'import',
      })
      writeExport(config.exportDir, seed.type, serializeDocument(body), DEFAULT_APP_ID)

      results.push({ type: seed.type, status: 'imported', detail: `r${result.revision}` })
    } catch (error) {
      results.push({ type: seed.type, status: 'failed', detail: error instanceof Error ? error.message : String(error) })
    }
  }

  for (const result of results) {
    console.log(`${result.status.padEnd(8)} ${result.type.padEnd(16)} ${result.detail}`)
  }

  if (results.some((result) => result.status === 'failed')) process.exitCode = 1
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
