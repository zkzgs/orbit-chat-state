export function joinProxyPath(proxyUrl: string, suffix: string) {
  const segment = String(suffix || '').replace(/^\/+/, '')
  const raw = String(proxyUrl || '').trim()
  try {
    const url = new URL(raw)
    url.pathname = `${url.pathname.replace(/\/+$/, '')}/${segment}`
    return url.href
  } catch {
    const base = raw.replace(/\/+$/, '')
    return segment ? `${base}/${segment}` : base
  }
}

export function joinWebSearchPath(baseUrl: string, suffix: string) {
  const raw = String(baseUrl || '').trim()
  let base = raw
  try {
    const url = new URL(raw)
    const pathname = url.pathname.replace(/\/+$/, '')
    if (!/\/websearch$/i.test(pathname)) url.pathname = `${pathname}/websearch`
    base = url.href
  } catch {
    const trimmed = raw.replace(/\/+$/, '')
    base = /\/websearch$/i.test(trimmed) ? trimmed : `${trimmed}/websearch`
  }
  return joinProxyPath(base, suffix)
}
