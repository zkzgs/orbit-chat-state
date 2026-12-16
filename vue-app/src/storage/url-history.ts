import { ref } from 'vue'

export function createUrlHistoryStore(
  storageKey: string,
  defaultUrls: string[],
  limit = 10,
) {
  const normalize = (value: string) =>
    String(value || '')
      .trim()
      .replace(/\/+$/, '')
  const defaults = () => defaultUrls.map(normalize).filter(Boolean)
  const history = ref<string[]>([])

  function read(): string[] {
    try {
      const raw = localStorage.getItem(storageKey)
      if (raw == null) return defaults()
      const parsed = JSON.parse(raw)
      if (!Array.isArray(parsed)) return defaults()
      const seen = new Set<string>()
      const list: string[] = []
      for (const item of parsed) {
        const url = normalize(String(item || ''))
        if (!url || seen.has(url)) continue
        seen.add(url)
        list.push(url)
        if (list.length >= limit) break
      }
      return list
    } catch {
      return defaults()
    }
  }

  function persist(next: string[]) {
    const list = next.slice(0, limit)
    history.value = list
    try {
      localStorage.setItem(storageKey, JSON.stringify(list))
    } catch {
      /* 浏览器禁止本地存储时仍更新当前页面中的列表 */
    }
    return list
  }

  function load() {
    const list = read()
    history.value = list
    return list
  }

  function remember(value: string) {
    const url = normalize(value)
    const list = history.value.filter((item) => item !== url)
    if (url) list.unshift(url)
    return persist(list)
  }

  function forget(value: string) {
    return persist(history.value.filter((item) => item !== normalize(value)))
  }

  function reset() {
    try {
      localStorage.removeItem(storageKey)
    } catch {
      /* ignore */
    }
    history.value = defaults()
  }

  return { history, load, remember, forget, reset }
}
