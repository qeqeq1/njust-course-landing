import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import matter from 'gray-matter'
import { defineConfig } from 'vitepress'

const SITE = 'https://m.njust.store'
const BASE = '/blog/'
const HOST = `${SITE}${BASE}`
const SRC_DIR = fileURLToPath(new URL('..', import.meta.url))

const description = '梨课程的产品更新、使用说明与开发记录。'

// 站点按静态文件直传，不依赖服务器重写，因此页面地址保留 .html。
function pageUrl(relativePath: string): string {
  if (relativePath === 'index.md') return HOST
  return `${HOST}${relativePath.replace(/\.md$/, '.html')}`
}

interface FeedPost {
  title: string
  url: string
  date: Date | null
  summary: string
}

function readFeedPosts(): FeedPost[] {
  const postsDir = path.join(SRC_DIR, 'posts')
  if (!fs.existsSync(postsDir)) return []

  return fs
    .readdirSync(postsDir)
    .filter((file) => file.endsWith('.md'))
    .map((file) => {
      const fullPath = path.join(postsDir, file)
      const { data, content } = matter(fs.readFileSync(fullPath, 'utf8'))
      const stats = fs.statSync(fullPath)
      const slug = file.replace(/\.md$/, '')
      const rawDate = data.date ?? stats.mtime
      const parsedDate = rawDate instanceof Date ? rawDate : new Date(rawDate)
      const fallbackSummary = content.replace(/^#\s+.*$/m, '').trim().split(/\r?\n/)[0] ?? ''

      return {
        title: String(data.title ?? slug),
        url: `${HOST}posts/${slug}.html`,
        date: Number.isNaN(parsedDate.getTime()) ? null : parsedDate,
        summary: String(data.summary ?? fallbackSummary),
        draft: data.draft === true,
      }
    })
    .filter((post) => !post.draft)
    .sort((a, b) => (b.date?.getTime() ?? 0) - (a.date?.getTime() ?? 0))
}

// 构建时把草稿整页排除，避免草稿出现在站点地图与直接访问的地址里。
// 开发服务器不排除，草稿仍可本地预览。
function draftPages(): string[] {
  const postsDir = path.join(SRC_DIR, 'posts')
  if (process.env.NODE_ENV !== 'production' || !fs.existsSync(postsDir)) return []

  return fs
    .readdirSync(postsDir)
    .filter((file) => file.endsWith('.md'))
    .filter((file) => matter(fs.readFileSync(path.join(postsDir, file), 'utf8')).data.draft === true)
    .map((file) => `posts/${file}`)
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function writeFeed(outDir: string): void {
  const posts = readFeedPosts()
  const lastBuild = posts[0]?.date?.toUTCString() ?? new Date().toUTCString()

  const items = posts
    .map((post) => {
      const pubDate = post.date ? `\n      <pubDate>${post.date.toUTCString()}</pubDate>` : ''
      return `    <item>
      <title>${escapeXml(post.title)}</title>
      <link>${escapeXml(post.url)}</link>
      <guid isPermaLink="true">${escapeXml(post.url)}</guid>${pubDate}
      <description>${escapeXml(post.summary)}</description>
    </item>`
    })
    .join('\n')

  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">
  <channel>
    <title>梨课程博客</title>
    <link>${HOST}</link>
    <description>${escapeXml(description)}</description>
    <language>zh-CN</language>
    <lastBuildDate>${lastBuild}</lastBuildDate>
    <atom:link href="${HOST}feed.xml" rel="self" type="application/rss+xml"/>
${items}
  </channel>
</rss>
`

  fs.writeFileSync(path.join(outDir, 'feed.xml'), xml, 'utf8')
}

export default defineConfig({
  base: BASE,
  lang: 'zh-CN',
  title: '梨课程博客',
  titleTemplate: ':title | 梨课程博客',
  description,
  srcExclude: ['**/README.md', ...draftPages()],
  outDir: '../blog',
  cacheDir: '../node_modules/.vitepress-cache',
  cleanUrls: false,
  sitemap: {
    hostname: SITE,
    // VitePress 用根相对路径拼 loc，base 会被丢掉，这里统一补上 /blog。
    transformItems(items) {
      const withBase = (url: string) => `${BASE}${url.replace(/^\//, '')}`
      return items.map((item) => ({
        ...item,
        url: withBase(item.url),
        links: item.links?.map((link) => ({ ...link, url: withBase(link.url) })),
      }))
    },
  },
  head: [
    ['link', { rel: 'icon', href: `${BASE}favicon.ico`, sizes: 'any' }],
    ['link', { rel: 'icon', type: 'image/png', href: `${BASE}favicon.png` }],
    ['link', { rel: 'apple-touch-icon', href: `${BASE}apple-touch-icon.png` }],
    ['meta', { name: 'theme-color', content: '#ffffff', media: '(prefers-color-scheme: light)' }],
    ['meta', { name: 'theme-color', content: '#121216', media: '(prefers-color-scheme: dark)' }],
    ['meta', { name: 'author', content: '梨课程' }],
    [
      'link',
      { rel: 'alternate', type: 'application/rss+xml', title: '梨课程博客', href: `${BASE}feed.xml` },
    ],
  ],
  markdown: {
    theme: {
      light: 'github-light',
      dark: 'github-dark',
    },
  },
  // title 与 description 由 VitePress 解析好传入（含站点级兜底），不直接读 siteConfig。
  transformHead({ pageData, title, description: pageDescription }) {
    const url = pageUrl(pageData.relativePath)
    const ogType = pageData.relativePath.startsWith('posts/') ? 'article' : 'website'

    return [
      ['link', { rel: 'canonical', href: url }],
      ['meta', { property: 'og:type', content: ogType }],
      ['meta', { property: 'og:site_name', content: '梨课程' }],
      ['meta', { property: 'og:title', content: title }],
      ['meta', { property: 'og:description', content: pageDescription }],
      ['meta', { property: 'og:url', content: url }],
      ['meta', { property: 'og:image', content: `${SITE}/og-image.jpg` }],
      ['meta', { property: 'og:locale', content: 'zh_CN' }],
      ['meta', { name: 'twitter:card', content: 'summary_large_image' }],
      ['meta', { name: 'twitter:title', content: title }],
      ['meta', { name: 'twitter:description', content: pageDescription }],
      ['meta', { name: 'twitter:image', content: `${SITE}/og-image.jpg` }],
    ]
  },
  buildEnd(siteConfig) {
    writeFeed(siteConfig.outDir)
  },
})
