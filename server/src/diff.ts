export interface DiffSummary {
  added: string[]
  removed: string[]
  changed: string[]
}

// 只比较顶层键，够用来生成「改了哪几项」的审计与发布摘要。
export function summarizeDiff(previous: unknown, next: unknown): DiffSummary {
  const before = isPlainObject(previous) ? previous : {}
  const after = isPlainObject(next) ? next : {}

  const beforeKeys = Object.keys(before)
  const afterKeys = Object.keys(after)
  const added = afterKeys.filter((key) => !beforeKeys.includes(key))
  const removed = beforeKeys.filter((key) => !afterKeys.includes(key))
  const changed = afterKeys.filter(
    (key) => beforeKeys.includes(key) && JSON.stringify(before[key]) !== JSON.stringify(after[key]),
  )

  return { added, removed, changed }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
