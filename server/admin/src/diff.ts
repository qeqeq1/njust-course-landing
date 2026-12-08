import { labelFor } from './config'

export interface DiffEntry {
  path: string
  label: string
  before: string
  after: string
}

function formatValue(value: unknown): string {
  if (value === undefined) return '（空）'
  if (value === null) return 'null'
  const text = typeof value === 'string' ? value : JSON.stringify(value, null, 0)
  if (text === undefined) return '（空）'
  return text.length > 120 ? `${text.slice(0, 120)}…` : text
}

export function diffValues(
  before: unknown,
  after: unknown,
  labels: Record<string, string>,
  path = '',
): DiffEntry[] {
  const entries: DiffEntry[] = []
  walk(before, after, path, entries)
  for (const entry of entries) {
    entry.label = labelFor(entry.path, labels)
  }
  return entries.slice(0, 100)
}

function walk(before: unknown, after: unknown, path: string, out: DiffEntry[]): void {
  if (out.length > 200) return

  const beforeIsObject = isPlainObject(before)
  const afterIsObject = isPlainObject(after)

  if (beforeIsObject && afterIsObject) {
    const keys = new Set([...Object.keys(before), ...Object.keys(after)])
    for (const key of keys) {
      const nextPath = path ? `${path}.${key}` : key
      if (!(key in before)) {
        out.push({ path: nextPath, label: nextPath, before: '（无）', after: formatValue(after[key]) })
      } else if (!(key in after)) {
        out.push({ path: nextPath, label: nextPath, before: formatValue(before[key]), after: '（已删除）' })
      } else {
        walk(before[key], after[key], nextPath, out)
      }
    }
    return
  }

  if (Array.isArray(before) && Array.isArray(after)) {
    if (before.length !== after.length) {
      out.push({
        path: path || '(root)',
        label: path || '(root)',
        before: `${before.length} 项`,
        after: `${after.length} 项`,
      })
    }
    const max = Math.max(before.length, after.length)
    for (let index = 0; index < max; index += 1) {
      const nextPath = `${path}[${index}]`
      if (index >= before.length) {
        out.push({ path: nextPath, label: nextPath, before: '（无）', after: formatValue(after[index]) })
      } else if (index >= after.length) {
        out.push({ path: nextPath, label: nextPath, before: formatValue(before[index]), after: '（已删除）' })
      } else {
        walk(before[index], after[index], nextPath, out)
      }
    }
    return
  }

  if (JSON.stringify(before) !== JSON.stringify(after)) {
    out.push({
      path: path || '(root)',
      label: path || '(root)',
      before: formatValue(before),
      after: formatValue(after),
    })
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
