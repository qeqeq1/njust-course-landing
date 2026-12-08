import { describe, expect, it } from 'vitest'
import { validateDocument } from '../src/validate.js'
import { builtinTypes } from '../src/seedTypes.js'

function fieldsOf(type: string) {
  return builtinTypes.find((item) => item.type === type)?.fields ?? []
}

const sha = 'a'.repeat(64)

const valid: Record<string, unknown> = {
  package_info: {
    version: 'v1.2.1',
    versionCode: 10122,
    sha256: sha,
    notes: '更新说明',
    download_url: 'https://cdn.example/app.apk',
  },
  latest: {
    version: 'v1.2.1',
    download_url: 'https://cdn.example/app.apk',
    sha256: sha,
    file_size: 1024,
  },
  notice: {
    items: [
      {
        id: 'a',
        title: '公告',
        body: '正文',
        startAt: '2026-11-20T08:00:00+08:00',
        endAt: '2026-11-21T08:00:00+08:00',
      },
    ],
  },
  semester_dates: {
    semesters: [{ term: '2026-2027-1', name: '2026-2027 学年第 1 学期', startDate: '2026-08-24' }],
  },
  common_links: {
    version: 1,
    groups: [{ title: '校园服务', links: [{ title: '官网', url: 'https://www.njust.edu.cn/' }] }],
  },
  feature_flags: { baiduNetdisk: true, baiduPromo: false },
  credits: { sections: [{ title: '开发', members: ['甲', { name: '乙', avatar: 'https://x/y.png' }] }] },
}

describe('validateDocument', () => {
  it('接受七类合法内容', () => {
    for (const [type, body] of Object.entries(valid)) {
      const issues = validateDocument(type, body, fieldsOf(type), true)
      expect(issues, `${type}: ${JSON.stringify(issues)}`).toHaveLength(0)
    }
  })

  it('拒绝错误版本号', () => {
    const issues = validateDocument('package_info', { version: '最新版' }, fieldsOf('package_info'), true)
    expect(issues.some((issue) => issue.path === 'version')).toBe(true)
  })

  it('拒绝非 https 下载地址', () => {
    const issues = validateDocument(
      'package_info',
      { version: 'v1.2.1', download_url: 'http://cdn.example/app.apk' },
      fieldsOf('package_info'),
      true,
    )
    expect(issues.some((issue) => issue.path === 'download_url')).toBe(true)
  })

  it('拒绝重复公告 id', () => {
    const issues = validateDocument(
      'notice',
      { items: [{ id: 'a', title: '一' }, { id: 'a', title: '二' }] },
      fieldsOf('notice'),
      true,
    )
    expect(issues.some((issue) => issue.message.includes('重复'))).toBe(true)
  })

  it('拒绝倒置的时间窗', () => {
    const issues = validateDocument(
      'notice',
      {
        items: [
          {
            id: 'a',
            title: '一',
            startAt: '2026-11-21T08:00:00+08:00',
            endAt: '2026-11-20T08:00:00+08:00',
          },
        ],
      },
      fieldsOf('notice'),
      true,
    )
    expect(issues.some((issue) => issue.path.endsWith('endAt'))).toBe(true)
  })

  it('拒绝非周一的开学日期', () => {
    const issues = validateDocument(
      'semester_dates',
      { semesters: [{ term: '2026-2027-1', name: '秋季', startDate: '2026-08-25' }] },
      fieldsOf('semester_dates'),
      true,
    )
    expect(issues.some((issue) => issue.message.includes('周一'))).toBe(true)
  })

  it('拒绝未知的功能开关', () => {
    const issues = validateDocument('feature_flags', { unknownFlag: true }, fieldsOf('feature_flags'), true)
    expect(issues.length).toBeGreaterThan(0)
  })

  it('拒绝非法链接协议', () => {
    const issues = validateDocument(
      'common_links',
      { groups: [{ title: '组', links: [{ title: '站点', url: 'ftp://x' }] }] },
      fieldsOf('common_links'),
      true,
    )
    expect(issues.some((issue) => issue.path.includes('url'))).toBe(true)
  })
})
