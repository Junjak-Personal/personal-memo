import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { resetSessionEpochCache, rotateSessionEpoch } from '../utils/session-epoch'

const requireSession = vi.fn<() => Promise<{ user: { owner: boolean }; epoch?: string }>>()
const deleteCookieSpy = vi.fn()
const headers = new Map<string, string>()
let reqHeaders: Record<string, string> = {}
let reqMethod = 'GET'
let cookiePresent: string | undefined = 'sealed-cookie'
let path = '/'
let siteUrl = 'https://memo.jun-devlog.win'
let dataDir = ''
let demoMode = false
let handle: typeof import('./auth').default

beforeAll(async () => {
  dataDir = await mkdtemp(join(tmpdir(), 'memo-auth-mw-'))
  vi.stubGlobal('defineEventHandler', <T>(handler: T) => handler)
  vi.stubGlobal('getRequestURL', () => new URL(path, 'https://memo.jun-devlog.win'))
  vi.stubGlobal('getRequestHeader', (_event: object, name: string) => reqHeaders[name.toLowerCase()])
  vi.stubGlobal('setResponseHeader', (_event: object, name: string, value: string) => headers.set(name, value))
  vi.stubGlobal('getCookie', () => cookiePresent)
  vi.stubGlobal('deleteCookie', deleteCookieSpy)
  vi.stubGlobal('useRuntimeConfig', () => ({ siteUrl, dataDir, demoMode, session: { name: 'memo-session' } }))
  vi.stubGlobal('createError', (opts: { statusCode: number; statusMessage?: string; message?: string }) =>
    Object.assign(new Error(opts.message ?? opts.statusMessage ?? 'error'), opts),
  )
  vi.stubGlobal('requireUserSession', requireSession)
  handle = (await import('./auth')).default
})

afterAll(async () => {
  vi.unstubAllGlobals()
  resetSessionEpochCache()
  await rm(dataDir, { recursive: true, force: true })
})

beforeEach(() => {
  headers.clear()
  reqHeaders = {}
  reqMethod = 'GET'
  cookiePresent = 'sealed-cookie'
  siteUrl = 'https://memo.jun-devlog.win'
  demoMode = false
  delete process.env.MEMO_DEMO_MODE
  deleteCookieSpy.mockReset()
  resetSessionEpochCache()
  requireSession.mockReset().mockResolvedValue({ user: { owner: true } })
})

async function request(target: string, method = 'GET', customHeaders: Record<string, string> = {}) {
  path = target
  reqMethod = method
  reqHeaders = Object.fromEntries(Object.entries(customHeaders).map(([k, v]) => [k.toLowerCase(), v]))
  await handle({ method: reqMethod, node: { req: { method: reqMethod, headers: reqHeaders } } } as unknown as Parameters<typeof handle>[0])
}

describe('인증·개인 API의 캐시 경계 및 쿠키·CSRF·에포크 방어', () => {
  it.each(['/api/_auth/session', '/api/auth/login'])('로그인 전에도 여는 %s 응답은 캐시에 남지 않는다', async (target) => {
    await request(target)
    expect(headers.get('cache-control')).toBe('no-store')
    expect(requireSession).not.toHaveBeenCalled()
  })

  it('인증된 메모 조회도 캐시에 남지 않는다', async () => {
    await request('/api/memos/fixture')
    expect(headers.get('cache-control')).toBe('no-store')
    expect(requireSession).toHaveBeenCalledOnce()
  })

  it('세션 쿠키가 없으면 requireUserSession 을 호출하지 않고 401 을 반환한다 (빈 Set-Cookie 방지)', async () => {
    cookiePresent = undefined
    await expect(request('/api/tree')).rejects.toMatchObject({ statusCode: 401 })
    expect(requireSession).not.toHaveBeenCalled()
    expect(headers.get('cache-control')).toBe('no-store')
  })

  it('인증 거절 전에 캐시 금지를 설정한다', async () => {
    requireSession.mockRejectedValue(new Error('unauthenticated'))
    await expect(request('/api/memos/fixture')).rejects.toThrow('unauthenticated')
    expect(headers.get('cache-control')).toBe('no-store')
  })

  it('일반 화면의 캐시 정책과 인증 경계는 건드리지 않는다', async () => {
    await request('/login')
    expect(headers.has('cache-control')).toBe(false)
    expect(requireSession).not.toHaveBeenCalled()
  })

  it('상태 변경 API 에서 형제 서브도메인(memo-test.jun-devlog.win) Origin 은 403 으로 차단한다', async () => {
    await expect(
      request('/api/memos', 'POST', { origin: 'https://memo-test.jun-devlog.win' }),
    ).rejects.toMatchObject({ statusCode: 403, statusMessage: 'csrf_blocked' })
  })

  it('상태 변경 API 에서 Sec-Fetch-Site: same-site 또는 cross-site 는 403 으로 차단한다', async () => {
    await expect(
      request('/api/oauth/requests/abc', 'POST', { 'sec-fetch-site': 'same-site', origin: 'https://memo.jun-devlog.win' }),
    ).rejects.toMatchObject({ statusCode: 403 })
    await expect(
      request('/api/trash', 'DELETE', { 'sec-fetch-site': 'cross-site' }),
    ).rejects.toMatchObject({ statusCode: 403 })
  })

  it('상태 변경 API 에서 정확히 같은 Origin + same-origin 은 허용한다', async () => {
    await request('/api/memos', 'POST', { origin: 'https://memo.jun-devlog.win', 'sec-fetch-site': 'same-origin' })
    expect(requireSession).toHaveBeenCalledOnce()
  })

  it('GET 요청은 Origin 이 없거나 위젯 조회일 때 CSRF 검사를 적용하지 않는다', async () => {
    await request('/api/tree', 'GET')
    expect(requireSession).toHaveBeenCalledOnce()
  })

  it('session-epoch 가 회전되면 이전 에포크 쿠키를 거부하고 쿠키를 삭제한다', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'memo-epoch-mw-'))
    const prev = dataDir
    dataDir = dir
    try {
      const nextEpoch = await rotateSessionEpoch(dir)
      requireSession.mockResolvedValue({ user: { owner: true }, epoch: 'stale-epoch' })
      await expect(request('/api/tree')).rejects.toMatchObject({ statusCode: 401 })
      expect(deleteCookieSpy).toHaveBeenCalledWith(expect.any(Object), 'memo-session', { path: '/' })

      requireSession.mockResolvedValue({ user: { owner: true }, epoch: nextEpoch })
      await request('/api/tree')
    } finally {
      dataDir = prev
      resetSessionEpochCache()
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('체험 모드(demoMode)에서는 /api/ext/* 와 /api/oauth/* 를 403 으로 차단한다', async () => {
    demoMode = true
    await expect(request('/api/ext/tree', 'GET')).rejects.toMatchObject({ statusCode: 403, statusMessage: 'demo_mode_restricted' })
    await expect(request('/api/oauth/connections', 'GET')).rejects.toMatchObject({ statusCode: 403, statusMessage: 'demo_mode_restricted' })
  })
})
