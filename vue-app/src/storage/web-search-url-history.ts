import { createUrlHistoryStore } from './url-history'

export const WEB_SEARCH_URL_HISTORY_KEY = 'orbit-web-search-url-history-v1'
export const WEB_SEARCH_URL_HISTORY_LIMIT = 10
export const DEFAULT_WEB_SEARCH_URL_HISTORY: string[] = []

const store = createUrlHistoryStore(
  WEB_SEARCH_URL_HISTORY_KEY,
  DEFAULT_WEB_SEARCH_URL_HISTORY,
  WEB_SEARCH_URL_HISTORY_LIMIT,
)

export const webSearchUrlHistory = store.history

export const loadWebSearchUrlHistory = store.load
export const rememberWebSearchUrl = store.remember
export const forgetWebSearchUrl = store.forget
export const clearWebSearchUrlHistory = store.reset

loadWebSearchUrlHistory()
