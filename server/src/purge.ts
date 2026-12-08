import { createRequire } from 'node:module'
import type { AppConfig } from './config.js'

// 阿里云 SDK 是 CommonJS，NodeNext 下默认导入拿不到构造函数，用 require 取。
const require = createRequire(import.meta.url)
const esaModule = require('@alicloud/esa20240910') as {
  default?: unknown
  PurgeCachesRequest?: new (input: Record<string, unknown>) => unknown
}
const EsiClient = (esaModule.default ?? esaModule) as new (config: unknown) => {
  purgeCaches(request: unknown): Promise<{ body?: { taskId?: string } }>
}
const PurgeCachesRequest = esaModule.PurgeCachesRequest as new (input: Record<string, unknown>) => unknown
const openapiModule = require('@alicloud/openapi-client') as { Config?: new (input: Record<string, unknown>) => unknown }
const OpenApiConfig = openapiModule.Config as new (input: Record<string, unknown>) => unknown

export interface PurgeResult {
  status: 'queued' | 'skipped' | 'failed'
  detail: string
  urls: string[]
  taskId?: string
}

// 调用 ESA PurgeCaches 按文件刷新。未配置凭据时返回 skipped，不假装成功。
export async function purgeFiles(urls: string[], config: AppConfig): Promise<PurgeResult> {
  const { siteId, accessKeyId, accessKeySecret, endpoint } = config.esa

  if (!siteId || !accessKeyId || !accessKeySecret) {
    return { status: 'skipped', detail: '未配置 ESA，跳过刷新', urls }
  }

  const numericSiteId = Number(siteId)
  if (!Number.isInteger(numericSiteId) || numericSiteId <= 0) {
    return { status: 'failed', detail: `ESA_SITE_ID 不是数字：${siteId}`, urls }
  }

  try {
    const client = new EsiClient(
      new OpenApiConfig({
        accessKeyId,
        accessKeySecret,
        endpoint,
      }),
    )

    const request = new PurgeCachesRequest({
      siteId: numericSiteId,
      type: 'file',
      content: { files: urls },
    })

    const response = await client.purgeCaches(request)
    const taskId = response.body?.taskId

    return {
      status: 'queued',
      detail: taskId ? `刷新任务已提交：${taskId}` : '刷新任务已提交',
      urls,
      taskId,
    }
  } catch (error) {
    return {
      status: 'failed',
      detail: error instanceof Error ? error.message : String(error),
      urls,
    }
  }
}
