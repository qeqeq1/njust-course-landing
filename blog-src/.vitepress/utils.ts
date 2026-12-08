// 日期在 frontmatter 里可能被解析成 Date，也可能是 "2026-11-30" 字符串。
// 统一按本地时区解析，避免纯日期字符串被当成 UTC 零点后在页面上显示成前一天。

export function toDate(value: unknown): Date | null {
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value
  }

  if (typeof value === 'string') {
    const matched = /^(\d{4})-(\d{2})-(\d{2})/.exec(value)
    if (matched) {
      return new Date(Number(matched[1]), Number(matched[2]) - 1, Number(matched[3]))
    }
  }

  if (typeof value === 'string' || typeof value === 'number') {
    const parsed = new Date(value)
    return Number.isNaN(parsed.getTime()) ? null : parsed
  }

  return null
}

export function formatDateText(value: unknown): string {
  const date = toDate(value)
  if (!date) return ''
  return `${date.getFullYear()} 年 ${date.getMonth() + 1} 月 ${date.getDate()} 日`
}

export function toIsoDate(value: unknown): string {
  const date = toDate(value)
  if (!date) return ''
  const month = `${date.getMonth() + 1}`.padStart(2, '0')
  const day = `${date.getDate()}`.padStart(2, '0')
  return `${date.getFullYear()}-${month}-${day}`
}

// 统一把文章链接收敛成带 .html 的形式：站点按静态文件直传，服务器不开重写规则。
export function toHtmlUrl(url: string): string {
  if (url.endsWith('.html')) return url
  return `${url.replace(/\/+$/, '')}.html`
}
