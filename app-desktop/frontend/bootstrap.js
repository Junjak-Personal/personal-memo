(() => {
  const site = new URL(__MEMO_SITE__)
  if (location.protocol === 'tauri:' || location.origin === 'http://tauri.localhost') {
    document.addEventListener('DOMContentLoaded', () => {
      const link = document.getElementById('connect')
      const target = document.getElementById('target')
      if (link && target) {
        link.href = site.href
        target.textContent = site.href
      }
    }, { once: true })
    return
  }
  if (location.origin !== site.origin) return
  // 불변 정적 자산·아이콘 API 는 브라우저/WebKit HTTP 캐시를 허용하고, 세션·메모·동적 API 는 no-store 경계를 유지한다.
  const IMMUTABLE_API_PREFIXES = ['/api/_nuxt_icon/', '/api/files/', '/api/originals/']
  const isImmutableApiRead = (pathname, method) => {
    const normalized = method.toUpperCase()
    if (normalized !== 'GET' && normalized !== 'HEAD') return false
    return IMMUTABLE_API_PREFIXES.some(prefix => pathname.startsWith(prefix))
  }
  const fetch = window.fetch.bind(window)
  window.fetch = (input, options) => {
    const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url, location.href)
    const method = options?.method ?? (typeof input === 'object' && input !== null && !(input instanceof URL) && typeof input.method === 'string' ? input.method : 'GET')
    const bypassCache = url.origin === site.origin
      && url.pathname.startsWith('/api/')
      && !isImmutableApiRead(url.pathname, method)
    return fetch(input, bypassCache
      ? { ...options, cache: 'no-store' }
      : options)
  }
})()
