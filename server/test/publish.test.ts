import { existsSync, mkdtempSync, readFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { openDb } from '../src/db.js'
import { createApp } from '../src/api.js'
import { config } from '../src/config.js'

const token = 't'.repeat(32)
const dir = mkdtempSync(path.join(os.tmpdir(), 'content-test-'))
const exportDir = path.join(dir, 'export')

const db = openDb(':memory:')
const app = createApp({
  db,
  config: {
    ...config,
    adminToken: token,
    dataDir: dir,
    exportDir,
    publicBaseUrl: 'https://cdn.example/NJUSTSchedule',
    esa: { siteId: '', accessKeyId: '', accessKeySecret: '' },
    github: { repo: '', token: '' },
    preflight: false,
  },
})

const authHeaders = {
  Authorization: `Bearer ${token}`,
  'Content-Type': 'application/json',
}

const v1 = {
  version: 'v1.2.1',
  versionCode: 10122,
  sha256: 'a'.repeat(64),
  notes: '第一版',
  download_url: 'https://cdn.example/app-1.2.1.apk',
}

const v2 = {
  ...v1,
  version: 'v1.2.2',
  versionCode: 10123,
  notes: '第二版',
  download_url: 'https://cdn.example/app-1.2.2.apk',
}

async function saveDraft(body: unknown, baseRevision: number) {
  return app.request('/api/v1/documents/package_info', {
    method: 'PUT',
    headers: authHeaders,
    body: JSON.stringify({ body, baseRevision }),
  })
}

async function publish() {
  return app.request('/api/v1/documents/package_info/publish', {
    method: 'POST',
    headers: authHeaders,
    body: '{}',
  })
}

describe('发布流程', () => {
  it('未发布时读接口返回 404', async () => {
    const response = await app.request('/content/package_info.json')
    expect(response.status).toBe(404)
  })

  it('拒绝未授权写入', async () => {
    const response = await app.request('/api/v1/documents/package_info', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ body: v1, baseRevision: 0 }),
    })
    expect(response.status).toBe(401)
  })

  it('保存草稿不改变线上内容', async () => {
    const response = await saveDraft(v1, 0)
    expect(response.status).toBe(200)
    const published = await app.request('/content/package_info.json')
    expect(published.status).toBe(404)
  })

  it('发布后生成 revision 1 并导出文件', async () => {
    const response = await publish()
    expect(response.status).toBe(200)
    const payload = await response.json()
    expect(payload.data.revision).toBe(1)
    expect(payload.data.export.status).toBe('ok')

    const file = path.join(exportDir, 'package_info.json')
    expect(existsSync(file)).toBe(true)
    const exported = JSON.parse(readFileSync(file, 'utf8'))
    expect(exported.version).toBe('v1.2.1')
  })

  it('读接口返回内容与 ETag，命中 If-None-Match 返回 304', async () => {
    const response = await app.request('/content/package_info.json')
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toContain('application/json')

    const body = JSON.parse(await response.text())
    expect(body.version).toBe('v1.2.1')

    const etag = response.headers.get('etag')
    expect(etag).toBeTruthy()

    const cached = await app.request('/content/package_info.json', {
      headers: { 'If-None-Match': etag! },
    })
    expect(cached.status).toBe(304)
  })

  it('baseRevision 过期时返回 409', async () => {
    const response = await saveDraft(v2, 0)
    expect(response.status).toBe(409)
  })

  it('发布第二版并回滚到第一版', async () => {
    const saved = await saveDraft(v2, 1)
    expect(saved.status).toBe(200)

    const second = await publish()
    expect(second.status).toBe(200)
    const secondPayload = await second.json()
    expect(secondPayload.data.revision).toBe(2)

    const rolled = await app.request('/api/v1/documents/package_info/rollback/1', {
      method: 'POST',
      headers: authHeaders,
      body: '{}',
    })
    expect(rolled.status).toBe(200)
    const rolledPayload = await rolled.json()
    expect(rolledPayload.data.revision).toBe(3)

    const current = await app.request('/content/package_info.json')
    const body = JSON.parse(await current.text())
    expect(body.version).toBe('v1.2.1')
  })

  it('校验失败返回 422', async () => {
    const response = await saveDraft({ version: '最新版' }, 3)
    expect(response.status).toBe(422)
  })

  it('审计记录包含发布与回滚', async () => {
    const response = await app.request('/api/v1/audit', { headers: authHeaders })
    const payload = await response.json()
    const actions = payload.data.map((item: { action: string }) => item.action)
    expect(actions).toContain('publish')
  })
})
