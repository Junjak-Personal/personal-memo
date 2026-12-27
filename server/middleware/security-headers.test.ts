import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

let applied: Record<string, string> = {}
let handle: typeof import('./security-headers').default
const origNodeEnv = process.env.NODE_ENV

beforeAll(async () => {
  vi.stubGlobal('defineEventHandler', <T>(handler: T) => handler)
  vi.stubGlobal('setResponseHeaders', (_event: object, headers: Record<string, string>) => {
    applied = { ...applied, ...headers }
  })
  handle = (await import('./security-headers')).default
})

afterAll(() => {
  process.env.NODE_ENV = origNodeEnv
  vi.unstubAllGlobals()
})

beforeEach(() => {
  applied = {}
})

describe('전역 보안 응답 헤더 미들웨어', () => {
  it('모든 정상 응답에 보안 헤더를 설정하고 x-powered-by 를 제거한다', () => {
    process.env.NODE_ENV = 'production'
    const removeHeader = vi.fn()
    handle({ node: { res: { removeHeader } } } as unknown as Parameters<typeof handle>[0])

    expect(applied['x-frame-options']).toBe('DENY')
    expect(applied['x-content-type-options']).toBe('nosniff')
    expect(applied['referrer-policy']).toBe('no-referrer')
    expect(applied['permissions-policy']).toContain('camera=()')
    expect(applied['strict-transport-security']).toBe('max-age=31536000; includeSubDomains')
    expect(applied['content-security-policy']).toContain("frame-ancestors 'none'")
    expect(applied['content-security-policy']).toContain('https://cdn.jsdelivr.net')
    expect(removeHeader).toHaveBeenCalledWith('x-powered-by')
  })

  it('개발 환경에서는 HSTS 를 강제하지 않는다', () => {
    process.env.NODE_ENV = 'development'
    handle({ node: { res: { removeHeader: vi.fn() } } } as unknown as Parameters<typeof handle>[0])

    expect(applied['strict-transport-security']).toBeUndefined()
    expect(applied['x-frame-options']).toBe('DENY')
  })
})
