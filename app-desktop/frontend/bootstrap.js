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

  // 웹 배포 업데이트 감지 및 저장 보호용 순수 DOM 헬퍼 (네이티브 IPC 권한 없음).
  const TYPING_IDLE_MS = 5000
  const OPEN_MODAL_SELECTOR = '[role="dialog"][data-state="open"], [aria-modal="true"]:not([data-state="closed"]), dialog[open]'
  const NOTICE_ATTR = 'data-memo-desktop-update-notice'

  let isComposing = false
  let lastUserInputAt = 0
  let noticeDismissed = false

  if (typeof document.addEventListener === 'function') {
    document.addEventListener('compositionstart', () => {
      isComposing = true
      lastUserInputAt = Date.now()
    }, true)
    document.addEventListener('compositionend', () => {
      isComposing = false
      lastUserInputAt = Date.now()
    }, true)
    document.addEventListener('input', () => {
      lastUserInputAt = Date.now()
    }, true)
  }

  const getBuildFingerprint = () => {
    const runtimeBuildId = window.__NUXT__?.config?.app?.buildId
    if (typeof runtimeBuildId === 'string' && runtimeBuildId.trim() && runtimeBuildId.trim().toLowerCase() !== 'dev') {
      return `nuxt:${runtimeBuildId.trim()}`
    }

    const scripts = document.scripts ? Array.from(document.scripts) : []
    for (const script of scripts) {
      const text = typeof script?.textContent === 'string' ? script.textContent : ''
      if (!text) continue
      const buildMatch = text.match(/buildId\s*:\s*"([^"]+)"/)
      if (buildMatch && buildMatch[1] && buildMatch[1].trim().toLowerCase() !== 'dev') {
        return `nuxt:${buildMatch[1].trim()}`
      }
    }

    for (const script of scripts) {
      if (script?.type !== 'importmap') continue
      const text = typeof script.textContent === 'string' ? script.textContent : ''
      const entryMatch = text.match(/"#entry"\s*:\s*"(\/_nuxt\/[^"]+)"/)
      if (entryMatch && entryMatch[1] && !entryMatch[1].includes('@vite')) {
        return `entry:${entryMatch[1]}`
      }
    }

    return ''
  }

  const querySelector = selector => (typeof document.querySelector === 'function' ? document.querySelector(selector) : null)

  const isCleanForReload = (now = Date.now()) => {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return false
    if (isComposing) return false
    if (lastUserInputAt > 0 && now - lastUserInputAt < TYPING_IDLE_MS) return false

    const saveStatus = querySelector('[data-testid="memo-save-status"]')
    if (saveStatus) {
      const state = typeof saveStatus.getAttribute === 'function' ? saveStatus.getAttribute('data-state') : saveStatus.dataset?.state
      if (state && state !== 'saved') return false
    }

    if (querySelector('[data-testid="memo-source-content-input"]')) return false
    if (querySelector('[data-testid="sidebar-pending-apply"]')) return false
    if (querySelector('[data-testid="new-memo-action-page"]')) return false
    if (querySelector('[data-testid="memo-draft-alert"]')) return false
    if (querySelector(OPEN_MODAL_SELECTOR)) return false

    const todoInput = querySelector('[data-testid="todo-add-input"]')
    if (todoInput && typeof todoInput.value === 'string' && todoInput.value.trim().length > 0) return false

    const loginInput = querySelector('[data-testid="login-password-input"]')
    if (loginInput && typeof loginInput.value === 'string' && loginInput.value.length > 0) return false

    return true
  }

  const hideUpdateNotice = () => {
    const existing = querySelector(`[${NOTICE_ATTR}]`)
    if (existing && typeof existing.remove === 'function') {
      existing.remove()
    }
  }

  const showUpdateNotice = () => {
    if (noticeDismissed || typeof document.createElement !== 'function' || !document.body) return
    if (querySelector(`[${NOTICE_ATTR}]`)) return

    const dark = typeof window.matchMedia === 'function' && window.matchMedia('(prefers-color-scheme: dark)').matches
    const box = document.createElement('div')
    box.setAttribute(NOTICE_ATTR, '1')
    box.setAttribute('role', 'status')
    box.setAttribute('aria-live', 'polite')
    Object.assign(box.style, {
      position: 'fixed',
      right: '16px',
      bottom: '16px',
      zIndex: '9999',
      display: 'flex',
      alignItems: 'center',
      gap: '10px',
      padding: '10px 14px',
      borderRadius: '10px',
      border: dark ? '1px solid rgba(255,255,255,0.16)' : '1px solid rgba(0,0,0,0.12)',
      background: dark ? 'rgba(24,24,27,0.96)' : 'rgba(255,255,255,0.96)',
      color: dark ? '#fafafa' : '#18181b',
      boxShadow: '0 8px 24px rgba(0,0,0,0.16)',
      fontFamily: '-apple-system, BlinkMacSystemFont, sans-serif',
      fontSize: '13px',
      lineHeight: '1.4',
    })

    const label = document.createElement('span')
    label.textContent = '새 버전이 배포되었습니다 · 저장 후 자동 새로고침'

    const reloadBtn = document.createElement('button')
    reloadBtn.type = 'button'
    reloadBtn.textContent = '지금 새로고침'
    Object.assign(reloadBtn.style, {
      border: 'none',
      borderRadius: '6px',
      padding: '5px 10px',
      cursor: 'pointer',
      fontSize: '12px',
      fontWeight: '600',
      background: dark ? '#fafafa' : '#18181b',
      color: dark ? '#18181b' : '#fafafa',
    })
    reloadBtn.addEventListener('click', () => {
      hideUpdateNotice()
      fetch(location.href, { cache: 'reload', credentials: 'same-origin' })
        .catch(() => {})
        .finally(() => location.reload())
    })

    const laterBtn = document.createElement('button')
    laterBtn.type = 'button'
    laterBtn.textContent = '나중에'
    Object.assign(laterBtn.style, {
      border: dark ? '1px solid rgba(255,255,255,0.2)' : '1px solid rgba(0,0,0,0.16)',
      borderRadius: '6px',
      padding: '5px 8px',
      cursor: 'pointer',
      fontSize: '12px',
      background: 'transparent',
      color: 'inherit',
    })
    laterBtn.addEventListener('click', () => {
      noticeDismissed = true
      hideUpdateNotice()
    })

    box.appendChild(label)
    box.appendChild(reloadBtn)
    box.appendChild(laterBtn)
    document.body.appendChild(box)
  }

  const getReloadReadiness = (now = Date.now()) => {
    if (noticeDismissed) return 'dismissed'
    return isCleanForReload(now) ? 'clean' : 'dirty'
  }

  window.__memoDesktop = Object.freeze({
    getBuildFingerprint,
    isCleanForReload,
    getReloadReadiness,
    showUpdateNotice,
    hideUpdateNotice,
    resetUpdateNotice: () => {
      noticeDismissed = false
    },
  })
})()
