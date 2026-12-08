import { createHash } from 'node:crypto'

// 键按字母序递归排序，保证同一份内容每次序列化得到相同字节。
function sortValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortValue)
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined)
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    return Object.fromEntries(entries.map(([key, item]) => [key, sortValue(item)]))
  }
  return value
}

export function serializeDocument(body: unknown): string {
  return `${JSON.stringify(sortValue(body), null, 2)}\n`
}

export function etagOf(text: string): string {
  return `"${createHash('sha256').update(text).digest('hex').slice(0, 16)}"`
}

export function hashBody(text: string): string {
  return createHash('sha256').update(text).digest('hex')
}
