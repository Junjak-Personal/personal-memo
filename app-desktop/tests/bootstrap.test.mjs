import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import assert from 'node:assert/strict'
import { test } from 'node:test'

const source = readFileSync(new URL('../frontend/bootstrap.js', import.meta.url), 'utf8')
const site = 'http://localhost:4710/'

function context(href, options = {}) {
  const calls = []
  const listeners = new Map()
  const selectors = options.selectors ?? {}
  const scripts = options.scripts ?? []
  const window = {
    fetch: async (...args) => {
      calls.push(args)
      return 'response'
    },
    __NUXT__: options.nuxt,
    matchMedia: () => ({ matches: false }),
  }
  const document = {
    scripts,
    addEventListener: (name, callback) => {
      if (name === 'DOMContentLoaded') {
        callback()
        return
      }
      if (!listeners.has(name)) listeners.set(name, [])
      listeners.get(name).push(callback)
    },
    getElementById: () => ({}),
    querySelector: selector => selectors[selector] ?? null,
  }
  const navigator = { onLine: options.onLine ?? true }
  vm.runInNewContext(source.replace('__MEMO_SITE__', JSON.stringify(site)), {
    URL,
    window,
    document,
    navigator,
    location: new URL(href),
  })
  const emit = name => {
    for (const fn of listeners.get(name) ?? []) fn()
  }
  return { window, calls, emit }
}

test('세션·메모 API 요청은 이전 HTTP 캐시를 재사용하지 않고 기존 옵션을 보존한다', async () => {
  const { window, calls } = context(site)
  const options = { method: 'DELETE', credentials: 'same-origin', headers: { accept: 'application/json' } }
  assert.equal(await window.fetch('/api/_auth/session', options), 'response')
  assert.equal(calls[0][0], '/api/_auth/session')
  assert.equal(calls[0][1].method, options.method)
  assert.equal(calls[0][1].credentials, options.credentials)
  assert.equal(calls[0][1].headers, options.headers)
  assert.equal(calls[0][1].cache, 'no-store')
  assert.equal(options.cache, undefined)
})

test('Request의 본문·URL은 바꾸지 않는다', async () => {
  const { window, calls } = context(site)
  const request = new Request(`${site}api/memos`, { method: 'POST', body: 'fixture' })
  await window.fetch(request)
  assert.equal(calls[0][0], request)
  assert.equal(calls[0][1].cache, 'no-store')
  assert.equal(await request.text(), 'fixture')
})

test('외부 요청과 정적 자원의 캐시 옵션은 보존한다', async () => {
  const { window, calls } = context(site)
  const options = { cache: 'force-cache' }
  await window.fetch('https://example.com/api/session', options)
  await window.fetch('/memo-logo.png', options)
  assert.equal(calls[0][1], options)
  assert.equal(calls[1][1], options)
})

test('불변 캐시 가능 경로(아이콘·이미지·원본 GET/HEAD)는 강제 no-store 예외로 기존 캐시 옵션을 유지한다', async () => {
  const { window, calls } = context(site)
  const options = { headers: { accept: 'image/webp' } }
  await window.fetch('/api/_nuxt_icon/lucide.json?icons=plus')
  await window.fetch('/api/files/assets/01ABC.webp', options)
  await window.fetch('/api/originals/assets/01ABC.png', { method: 'HEAD' })
  await window.fetch(new Request(`${site}api/files/assets/02DEF.webp`, { method: 'GET' }))
  assert.equal(calls[0][1], undefined)
  assert.equal(calls[1][1], options)
  assert.equal(calls[2][1].cache, undefined)
  assert.equal(calls[3][1], undefined)
})

test('불변 경로라도 쓰기 메서드·경로 우회·유사 접두사와 동적 API 는 no-store 보안 경계를 유지한다', async () => {
  const { window, calls } = context(site)
  await window.fetch('/api/files/assets/01ABC.webp', { method: 'POST' })
  await window.fetch(new Request(`${site}api/originals/assets/01ABC.png`, { method: 'DELETE' }))
  await window.fetch('/api/files/../memos/01ABC')
  await window.fetch('/api/files-extra/01ABC')
  await window.fetch('/api/tree')
  await window.fetch('/api/memos/01ABC')
  await window.fetch('/api/ext/01ABC')
  await window.fetch('/api/attachments/01ABC')
  for (const call of calls) {
    assert.equal(call[1].cache, 'no-store')
  }
})

test('허용 출처가 아닌 페이지에는 fetch와 데스크톱 헬퍼를 덮어쓰지 않는다', async () => {
  const { window, calls } = context('https://example.com/')
  await window.fetch('/api/session')
  assert.equal(calls[0][1], undefined)
  assert.equal(window.__memoDesktop, undefined)
})

test('현재 로드된 페이지의 Nuxt buildId 또는 importmap entry 지문을 추출한다', () => {
  const fromRuntime = context(site, {
    nuxt: { config: { app: { buildId: '2daab5d3-7339-4031-8187-ba2b71ffc350' } } },
  })
  assert.equal(
    fromRuntime.window.__memoDesktop.getBuildFingerprint(),
    'nuxt:2daab5d3-7339-4031-8187-ba2b71ffc350',
  )

  const fromDeferredScript = context(site, {
    scripts: [
      { type: 'abc-text/javascript', textContent: 'window.__NUXT__.config={app:{buildId:"build-inline-1"}}' },
    ],
  })
  assert.equal(fromDeferredScript.window.__memoDesktop.getBuildFingerprint(), 'nuxt:build-inline-1')

  const fromImportMap = context(site, {
    scripts: [
      { type: 'importmap', textContent: '{"imports":{"#entry":"/_nuxt/CVrdHIVy.js"}}' },
    ],
  })
  assert.equal(fromImportMap.window.__memoDesktop.getBuildFingerprint(), 'entry:/_nuxt/CVrdHIVy.js')

  const devMode = context(site, {
    nuxt: { config: { app: { buildId: 'dev' } } },
    scripts: [
      { type: 'importmap', textContent: '{"imports":{"#entry":"/_nuxt/@vite/client"}}' },
    ],
  })
  assert.equal(devMode.window.__memoDesktop.getBuildFingerprint(), '')
})

test('편집기가 저장 완료·유휴·온라인일 때만 자동 새로고침을 허용하고 미저장 상태를 보호한다', () => {
  const savedAttr = state => ({ getAttribute: name => (name === 'data-state' ? state : null) })

  const clean = context(site, {
    selectors: { '[data-testid="memo-save-status"]': savedAttr('saved') },
  })
  assert.equal(clean.window.__memoDesktop.isCleanForReload(), true)
  assert.equal(clean.window.__memoDesktop.getReloadReadiness(), 'clean')

  for (const state of ['dirty', 'saving', 'error', 'offline', 'conflict', 'format']) {
    const busy = context(site, {
      selectors: { '[data-testid="memo-save-status"]': savedAttr(state) },
    })
    assert.equal(busy.window.__memoDesktop.isCleanForReload(), false, `state=${state}`)
    assert.equal(busy.window.__memoDesktop.getReloadReadiness(), 'dirty', `state=${state}`)
  }

  for (const blocker of [
    '[data-testid="memo-source-content-input"]',
    '[data-testid="sidebar-pending-apply"]',
    '[data-testid="new-memo-action-page"]',
    '[data-testid="memo-draft-alert"]',
    '[role="dialog"][data-state="open"], [aria-modal="true"]:not([data-state="closed"]), dialog[open]',
  ]) {
    const blocked = context(site, { selectors: { [blocker]: {} } })
    assert.equal(blocked.window.__memoDesktop.isCleanForReload(), false, blocker)
  }

  const typingTodo = context(site, {
    selectors: { '[data-testid="todo-add-input"]': { value: '장보기' } },
  })
  assert.equal(typingTodo.window.__memoDesktop.isCleanForReload(), false)

  const offline = context(site, { onLine: false })
  assert.equal(offline.window.__memoDesktop.isCleanForReload(), false)

  const composing = context(site)
  composing.emit('compositionstart')
  assert.equal(composing.window.__memoDesktop.isCleanForReload(Date.now() + 10_000), false)
  composing.emit('compositionend')
  assert.equal(composing.window.__memoDesktop.isCleanForReload(Date.now() + 1000), false)
  assert.equal(composing.window.__memoDesktop.isCleanForReload(Date.now() + 6000), true)
})
