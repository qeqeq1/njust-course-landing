import { createRequire } from 'node:module'
import { buildSchema, type FieldNode } from './fields.js'
import type { ValidationIssue } from './types.js'

interface JsonValidator {
  (data: unknown): boolean
  errors?: Array<{ instancePath: string; message?: string }> | null
}

interface AjvInstance {
  compile(schema: object): JsonValidator
}

const require = createRequire(import.meta.url)
const ajvModule = require('ajv') as { default?: unknown }
const AjvCtor = (ajvModule.default ?? ajvModule) as new (options: object) => AjvInstance
const formatsModule = require('ajv-formats') as { default?: unknown }
const addFormats = (formatsModule.default ?? formatsModule) as (ajv: unknown) => void

const ajv = new AjvCtor({ allErrors: true, strict: false })
addFormats(ajv)

const validatorCache = new Map<string, JsonValidator>()

const versionPattern = /^v?(\d+)\.(\d+)\.(\d+)/
const httpsPattern = /^https:\/\/[^\s]+$/i
const httpPattern = /^https?:\/\/[^\s]+$/i
const timePattern = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?(\.\d+)?(Z|[+-]\d{2}:\d{2})$/
const datePattern = /^(\d{4})-(\d{2})-(\d{2})$/

function compareVersion(left: string, right: string): number | null {
  const a = versionPattern.exec(left)
  const b = versionPattern.exec(right)
  if (!a || !b) return null
  for (let index = 1; index <= 3; index += 1) {
    const diff = Number(a[index]) - Number(b[index])
    if (diff !== 0) return diff
  }
  return 0
}

function isHttps(value: unknown): boolean {
  return typeof value === 'string' && httpsPattern.test(value)
}

function isHttp(value: unknown): boolean {
  return typeof value === 'string' && httpPattern.test(value)
}

function checkHttps(issues: ValidationIssue[], path: string, value: unknown): void {
  if (value === undefined) return
  if (!isHttps(value)) issues.push({ path, message: '必须是 https 地址' })
}

function checkTime(issues: ValidationIssue[], path: string, value: unknown): Date | null {
  if (value === undefined) return null
  if (typeof value !== 'string' || !timePattern.test(value)) {
    issues.push({ path, message: '必须是带时区的 ISO 8601 时间，例如 2026-11-20T08:00:00+08:00' })
    return null
  }
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) {
    issues.push({ path, message: '时间无法解析' })
    return null
  }
  return date
}

function isMonday(value: string): boolean {
  const matched = datePattern.exec(value)
  if (!matched) return false
  const year = Number(matched[1])
  const month = Number(matched[2])
  const day = Number(matched[3])
  const date = new Date(Date.UTC(year, month - 1, day))
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) {
    return false
  }
  return date.getUTCDay() === 1
}

function validateVersion(body: any, issues: ValidationIssue[]): void {
  const version = String(body?.version ?? '')
  if (!versionPattern.test(version)) {
    issues.push({ path: 'version', message: '版本号应形如 v1.2.1' })
  }
}

function validatePackageInfo(body: any, issues: ValidationIssue[]): void {
  validateVersion(body, issues)
  checkHttps(issues, 'downloadUrl', body?.downloadUrl)
  checkHttps(issues, 'download_url', body?.download_url)
  checkHttps(issues, 'url', body?.url)
}

function validateLatest(body: any, issues: ValidationIssue[]): void {
  validateVersion(body, issues)
  checkHttps(issues, 'download_url', body?.download_url)
}

function validateNotice(body: any, issues: ValidationIssue[]): void {
  const seen = new Set<string>()
  const items: any[] = Array.isArray(body?.items) ? body.items : []

  items.forEach((item, index) => {
    const base = `items[${index}]`
    if (item && typeof item.id === 'string') {
      if (seen.has(item.id)) issues.push({ path: `${base}.id`, message: `公告 id 重复：${item.id}` })
      seen.add(item.id)
    }

    const start = checkTime(issues, `${base}.startAt`, item?.startAt)
    const end = checkTime(issues, `${base}.endAt`, item?.endAt)
    if (start && end && start.getTime() > end.getTime()) {
      issues.push({ path: `${base}.endAt`, message: '下线时间必须晚于生效时间' })
    }

    if (item?.url !== undefined && !isHttps(item.url)) {
      issues.push({ path: `${base}.url`, message: '详情链接必须是 https 地址' })
    }

    if (typeof item?.minVersion === 'string' && typeof item?.maxVersion === 'string') {
      const compared = compareVersion(item.minVersion, item.maxVersion)
      if (compared === null) {
        issues.push({ path: `${base}.minVersion`, message: '版本号格式应为 1.2.3' })
      } else if (compared > 0) {
        issues.push({ path: `${base}.maxVersion`, message: '最高版本不能低于最低版本' })
      }
    }
  })
}

function validateSemesterDates(body: any, issues: ValidationIssue[]): void {
  const semesters: any[] = Array.isArray(body?.semesters) ? body.semesters : []
  semesters.forEach((item, index) => {
    if (typeof item?.startDate !== 'string') return
    if (!datePattern.test(item.startDate)) {
      issues.push({ path: `semesters[${index}].startDate`, message: '日期格式应为 YYYY-MM-DD' })
      return
    }
    if (!isMonday(item.startDate)) {
      issues.push({ path: `semesters[${index}].startDate`, message: '开学日期必须是周一' })
    }
  })
}

function validateCommonLinks(body: any, issues: ValidationIssue[]): void {
  const groups: any[] = Array.isArray(body?.groups) ? body.groups : []
  let total = 0

  groups.forEach((group, groupIndex) => {
    const links: any[] = Array.isArray(group?.links) ? group.links : []
    total += links.length
    links.forEach((link, linkIndex) => {
      if (!isHttp(link?.url)) {
        issues.push({
          path: `groups[${groupIndex}].links[${linkIndex}].url`,
          message: '链接必须是 http 或 https 地址',
        })
      }
    })
  })

  if (total > 100) {
    issues.push({ path: 'groups', message: `链接总数不能超过 100 条，当前 ${total} 条` })
  }
}

function validateCredits(body: any, issues: ValidationIssue[]): void {
  const sections: any[] = Array.isArray(body?.sections) ? body.sections : []
  sections.forEach((section, index) => {
    if (Array.isArray(section?.members) && section.members.length === 0) {
      issues.push({ path: `sections[${index}].members`, message: '分组至少需要一名成员' })
    }
  })
}

const businessRules: Record<string, (body: any, issues: ValidationIssue[]) => void> = {
  package_info: validatePackageInfo,
  latest: validateLatest,
  notice: validateNotice,
  semester_dates: validateSemesterDates,
  common_links: validateCommonLinks,
  credits: validateCredits,
}

function compile(fields: FieldNode[], strict: boolean): JsonValidator {
  const schema = buildSchema(fields, !strict)
  const key = JSON.stringify(schema)
  const cached = validatorCache.get(key)
  if (cached) return cached
  const validator = ajv.compile(schema)
  validatorCache.set(key, validator)
  return validator
}

export function validateDocument(
  type: string,
  body: unknown,
  fields: FieldNode[],
  builtin: boolean,
): ValidationIssue[] {
  const issues: ValidationIssue[] = []
  const validator = compile(fields, builtin && type === 'feature_flags')
  const ok = validator(body)

  if (!ok && validator.errors) {
    for (const error of validator.errors) {
      issues.push({
        path: error.instancePath.replace(/^\//, '').replace(/\//g, '.') || '(root)',
        message: error.message ?? '不符合 Schema',
      })
    }
  }

  const rule = builtin ? businessRules[type] : undefined
  if (rule && body && typeof body === 'object') {
    rule(body, issues)
  }

  return issues
}
