import { createContentLoader } from 'vitepress'
import { formatDateText, toHtmlUrl, toIsoDate } from '../utils'

export interface PostItem {
  title: string
  url: string
  iso: string
  dateText: string
  summary: string
  tags: string[]
}

declare const data: PostItem[]
export { data }

const isProduction = process.env.NODE_ENV === 'production'

export default createContentLoader('posts/*.md', {
  transform(raw): PostItem[] {
    return raw
      .filter(({ frontmatter }) => !isProduction || frontmatter.draft !== true)
      .map(({ url, frontmatter }) => {
        const tags = frontmatter.tags
        return {
          title: String(frontmatter.title ?? ''),
          url: toHtmlUrl(url),
          iso: toIsoDate(frontmatter.date),
          dateText: formatDateText(frontmatter.date),
          summary: String(frontmatter.summary ?? ''),
          tags: Array.isArray(tags) ? tags.map(String) : tags ? [String(tags)] : [],
        }
      })
      .sort((a, b) => (a.iso < b.iso ? 1 : a.iso > b.iso ? -1 : 0))
  },
})
