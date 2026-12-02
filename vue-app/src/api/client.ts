import { useWorkspaceStore } from '../stores/workspace'
import { joinProxyPath } from '../utils/proxy-url'
import { imageStorage } from '../storage/database'
import { requestNetworkError } from './request-error.js'

interface ProxyConfig {
  proxyEnabled: boolean
  proxyUrl: string
}

export function buildApiEndpoint(input: string, suffix: string) {
  let value = input.trim().replace(/\/$/, '')
  if (!value) return ''
  if (value.endsWith(suffix)) return value
  const knownEndpoint =
    /\/(chat\/completions|responses|images\/generations|images\/edits)$/
  if (knownEndpoint.test(value))
    return `${value.replace(knownEndpoint, '')}${suffix}`
  if (value.endsWith('/v1') || value.endsWith('/api'))
    return `${value}${suffix}`
  if (!/^https?:\/\//i.test(value)) return value
  const url = new URL(value)
  if (url.pathname === '/') {
    url.pathname = `/v1${suffix}`
    return url.href
  }
  return value
}

export function chatEndpoint(settings: {
  chatBaseUrl: string
  chatApiFormat: string
}) {
  return buildApiEndpoint(
    settings.chatBaseUrl,
    settings.chatApiFormat === 'responses' ? '/responses' : '/chat/completions',
  )
}

export function buildModelsEndpoint(input: string) {
  const value = input
    .trim()
    .replace(/\/$/, '')
    .replace(/\/(chat\/completions|responses|images\/generations|models)$/, '')
  if (!value) return ''
  if (!/^https?:\/\//i.test(value)) return `${value}/models`
  const url = new URL(value)
  if (url.pathname === '/') {
    url.pathname = '/v1/models'
    return url.href
  }
  return `${value}/models`
}

export function normalizeProxyUrl(value: string) {
  return String(value || '')
    .trim()
    .replace(/\/+$/, '')
}

export function routeApiRequest(
  endpoint: string,
  options: RequestInit = {},
  proxyConfig: ProxyConfig = useWorkspaceStore().state.settings,
) {
  if (!proxyConfig.proxyEnabled) return { endpoint, options }
  const proxyUrl = normalizeProxyUrl(proxyConfig.proxyUrl)
  if (!proxyUrl) throw new Error('已启用代理, 但代理地址为空')
  const targetUrl = new URL(endpoint).href
  const headers = new Headers(options.headers || {})
  headers.set('X-Orbit-Target-Url', targetUrl)
  return {
    endpoint: joinProxyPath(proxyUrl, 'proxy'),
    options: { ...options, headers },
  }
}

export async function apiFetch(
  endpoint: string,
  options: RequestInit = {},
  proxyConfig: ProxyConfig = useWorkspaceStore().state.settings,
  onSent?: () => void,
) {
  const request = routeApiRequest(endpoint, options, proxyConfig)
  try {
    const response = fetch(request.endpoint, request.options)
    onSent?.()
    return await response
  } catch (error) {
    if ((error as Error).name !== 'AbortError' && !options.signal?.aborted)
      throw requestNetworkError(proxyConfig.proxyEnabled)
    throw error
  }
}

function withVideoContentAuth(source: string, options: RequestInit = {}) {
  const key = useWorkspaceStore().state.settings.imageApiKey
  if (!key || !/\/videos\/[^/]+\/content(?:\?|$)/i.test(source)) return options
  const headers = new Headers(options.headers || {})
  if (!headers.has('Authorization')) headers.set('Authorization', `Bearer ${key}`)
  return { ...options, headers }
}

// 相对取文件地址 (/v1/videos/{id}/content) 要按生图接口根地址补全，
// 否则浏览器会把根路径当作页面位置解析，本地打开时变成 file:///...。
export function resolveMediaSource(source: string) {
  if (
    typeof source === 'string' &&
    source.startsWith('/') &&
    !source.startsWith('//')
  ) {
    const base = useWorkspaceStore().state.settings.imageBaseUrl
    if (/^https?:\/\//i.test(base || '')) {
      try {
        return new URL(source, base).href
      } catch {
        return source
      }
    }
  }
  return source
}

export function resourceFetch(source: string, options: RequestInit = {}) {
  source = resolveMediaSource(source)
  if (imageStorage.isSource(source))
    return imageStorage
      .readBlob(source)
      .then((blob: Blob) => new Response(blob))
  const nextOptions = withVideoContentAuth(source, options)
  return useWorkspaceStore().state.settings.proxyEnabled &&
    /^https?:\/\//i.test(source)
    ? apiFetch(source, nextOptions)
    : fetch(source, nextOptions)
}
