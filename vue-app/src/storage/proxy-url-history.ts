import { createUrlHistoryStore } from './url-history'

export const PROXY_URL_HISTORY_KEY = 'orbit-proxy-url-history-v1'
export const PROXY_URL_HISTORY_LIMIT = 10
const LEGACY_PRESET_DISMISSED_KEY = 'orbit-proxy-url-preset-dismissed-v1'
export const DEFAULT_PROXY_URL_HISTORY = [
  'http://127.0.0.1:8787',
  'https://orbit-proxy.zkzgs.workers.dev',
]

const store = createUrlHistoryStore(
  PROXY_URL_HISTORY_KEY,
  DEFAULT_PROXY_URL_HISTORY,
  PROXY_URL_HISTORY_LIMIT,
)

export const proxyUrlHistory = store.history

function forgetLegacyDismissedKey() {
  try {
    localStorage.removeItem(LEGACY_PRESET_DISMISSED_KEY)
  } catch {
    /* ignore */
  }
}

export function loadProxyUrlHistory(): string[] {
  forgetLegacyDismissedKey()
  return store.load()
}

export function rememberProxyUrl(value: string): string[] {
  forgetLegacyDismissedKey()
  return store.remember(value)
}

export function forgetProxyUrl(value: string): string[] {
  return store.forget(value)
}

export function clearProxyUrlHistory() {
  forgetLegacyDismissedKey()
  store.reset()
}

loadProxyUrlHistory()
