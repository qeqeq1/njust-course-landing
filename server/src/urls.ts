import type { ContentType } from './types.js'
import { DEFAULT_APP_ID } from './seedTypes.js'

export interface UrlPair {
  baseUrl: string
  latestUrl: string
}

// 默认应用的地址保持历史形态，其他应用统一放到 <base>/<app>/ 下。
export function contentUrl(config: UrlPair, appId: string, type: ContentType): string {
  if (appId !== DEFAULT_APP_ID) return `${config.baseUrl}/${appId}/${type}.json`
  return type === 'latest' ? config.latestUrl : `${config.baseUrl}/${type}.json`
}

export function fileUrls(config: UrlPair, appId: string, types: ContentType[]): string[] {
  return types.map((type) => contentUrl(config, appId, type))
}

export function urlForType(config: UrlPair, type: ContentType): string {
  return type === 'latest' ? config.latestUrl : `${config.baseUrl}/${type}.json`
}
