import fs from 'node:fs'
import path from 'node:path'
import type { ContentType } from './types.js'
import { DEFAULT_APP_ID } from './seedTypes.js'

function ensureDir(dir: string): void {
  fs.mkdirSync(dir, { recursive: true })
}

// 默认应用沿用根目录，其余应用放到 <app>/ 下，避免同名类型互相覆盖。
export function exportPath(dir: string, appId: string, type: ContentType): string {
  return appId === DEFAULT_APP_ID ? path.join(dir, `${type}.json`) : path.join(dir, appId, `${type}.json`)
}

// 先写临时文件再 rename，避免读方看到写了一半的文件。
export function writeExport(dir: string, type: ContentType, text: string, appId = DEFAULT_APP_ID): string {
  const target = exportPath(dir, appId, type)
  ensureDir(path.dirname(target))
  const temp = `${target}.tmp`
  fs.writeFileSync(temp, text, 'utf8')
  fs.renameSync(temp, target)
  return target
}

export function readExport(dir: string, type: ContentType): string | null {
  const target = path.join(dir, `${type}.json`)
  if (!fs.existsSync(target)) return null
  return fs.readFileSync(target, 'utf8')
}
