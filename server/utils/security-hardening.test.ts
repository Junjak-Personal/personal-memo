import { mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { H3Event } from 'h3'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { buildMcpServer } from '../mcp/tools'
import { MemoStore } from '../memo/store'
import { isAllowedClientId } from '../oauth/client'
import { OAuthGrants } from '../oauth/grants'
import { getClientIp, resetSecurityAlerts, securityLog, sendSecurityAlert } from './client-info'
import { assertLoginAllowed, recordLoginFailure, recordLoginSuccess, resetLoginGuard } from './login-guard'
import { IpRateLimiter } from './rate-limit'
import { getSessionEpoch, isSessionEpochValid, resetSessionEpochCache, rotateSessionEpoch } from './session-epoch'

function makeEvent(headers: Record<string, string>, remoteAddress?: string): H3Event {
  return {
    node: {
      req: {
        headers: Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v])),
        socket: { remoteAddress },
      },
    },
  } as unknown as H3Event
}

beforeEach(() => {
  vi.stubGlobal('createError', (opts: { statusCode: number; statusMessage?: string; message?: string; data?: unknown }) =>
    Object.assign(new Error(opts.message ?? opts.statusMessage ?? 'error'), opts),
  )
  resetLoginGuard()
  resetSecurityAlerts()
  resetSessionEpochCache()
})

afterEach(() => {
  vi.unstubAllGlobals()
  delete process.env.NUXT_ALERT_WEBHOOK_URL
})

describe('클라이언트 IP 추출·구조화 로그·Discord 알림', () => {
  it('루프백 프록시 뒤일 때만 CF-Connecting-IP 를 신뢰하고 비루프백에서는 무시한다', () => {
    expect(getClientIp(makeEvent({ 'cf-connecting-ip': '203.0.113.10' }, '127.0.0.1'))).toBe('203.0.113.10')
    expect(getClientIp(makeEvent({ 'cf-connecting-ip': '203.0.113.10' }, '::ffff:127.0.0.1'))).toBe('203.0.113.10')
    expect(getClientIp(makeEvent({ 'cf-connecting-ip': '1.2.3.4' }, '198.51.100.7'))).toBe('198.51.100.7')
  })

  it('securityLog 는 IP·ray·ua·이벤트가 담긴 JSON 줄을 출력한다', () => {
    const spy = vi.spyOn(console, 'info').mockImplementation(() => {})
    const entry = securityLog(makeEvent({ 'cf-connecting-ip': '203.0.113.5', 'cf-ray': 'abc-NRT', 'user-agent': 'TestUA' }, '127.0.0.1'), 'auth.login.ok', { newIp: true })
    expect(entry.ip).toBe('203.0.113.5')
    expect(entry.ray).toBe('abc-NRT')
    expect(entry.event).toBe('auth.login.ok')
    expect(spy).toHaveBeenCalledOnce()
    expect(() => JSON.parse(String(spy.mock.calls[0]?.[0]))).not.toThrow()
    spy.mockRestore()
  })

  it('sendSecurityAlert 는 쿨다운을 적용하고 웹훅 URL 이 있을 때만 POST 한다', () => {
    const mockFetch = vi.fn().mockResolvedValue(new Response(null, { status: 204 }))
    expect(sendSecurityAlert('warn', 'No URL', { ip: '1.1.1.1' }, { fetchImpl: mockFetch })).toBe(false)

    process.env.NUXT_ALERT_WEBHOOK_URL = 'https://discord.example/api/webhooks/1/tok'
    expect(sendSecurityAlert('warn', 'Lockout', { ip: '1.1.1.1' }, { cooldownKey: 'lock:1.1.1.1', cooldownMs: 60_000, fetchImpl: mockFetch })).toBe(true)
    expect(sendSecurityAlert('warn', 'Lockout', { ip: '1.1.1.1' }, { cooldownKey: 'lock:1.1.1.1', cooldownMs: 60_000, fetchImpl: mockFetch })).toBe(false)
    expect(mockFetch).toHaveBeenCalledOnce()
  })
})

describe('IP별 로그인 잠금 및 전역 서킷 브레이커', () => {
  it('공격자 IP 가 5회 실패해 잠겨도 다른 IP 의 정상 로그인은 막히지 않는다', () => {
    const t = 1_700_000_000_000
    for (let i = 0; i < 5; i++) recordLoginFailure('198.51.100.9', t)
    expect(() => assertLoginAllowed('198.51.100.9', t + 1000)).toThrow()
    expect(() => assertLoginAllowed('203.0.113.2', t + 1000)).not.toThrow()

    recordLoginSuccess('198.51.100.9')
    expect(() => assertLoginAllowed('198.51.100.9', t + 1000)).not.toThrow()
  })

  it('분산 공격으로 50회 누적되면 전역 서킷 브레이커가 동작한다', () => {
    const t = 1_700_000_000_000
    for (let i = 0; i < 50; i++) recordLoginFailure(`198.51.100.${i}`, t)
    expect(() => assertLoginAllowed('203.0.113.99', t + 1000)).toThrow()
  })
})

describe('엔드포인트 IP 속도 제한기', () => {
  it('한도를 넘으면 429 대상(allowed=false)을 반환하고 윈도우가 지나면 초기화된다', () => {
    let now = 10_000
    const limiter = new IpRateLimiter(2, 5000, () => now)
    expect(limiter.consume('1.1.1.1').allowed).toBe(true)
    expect(limiter.consume('1.1.1.1').allowed).toBe(true)
    const blocked = limiter.consume('1.1.1.1')
    expect(blocked.allowed).toBe(false)
    expect(blocked.retryAfterSec).toBe(5)
    now += 6000
    expect(limiter.consume('1.1.1.1').allowed).toBe(true)
  })
})

describe('서버 측 session-epoch', () => {
  it('초기에는 null 로 기존 쿠키를 허용하고, 회전 후에는 0600 파일에 저장해 이전 에포크를 거부한다', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'memo-epoch-'))
    try {
      expect(await getSessionEpoch(dir)).toBeNull()
      expect(isSessionEpochValid(undefined, null)).toBe(true)

      const epoch = await rotateSessionEpoch(dir)
      expect(epoch.length).toBeGreaterThanOrEqual(16)
      const info = await stat(join(dir, 'session-epoch'))
      expect(info.mode & 0o777).toBe(0o600)
      expect(isSessionEpochValid(undefined, epoch)).toBe(false)
      expect(isSessionEpochValid('old', epoch)).toBe(false)
      expect(isSessionEpochValid(epoch, epoch)).toBe(true)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})

describe('OAuth CIMD 쿼리 차단·대기 요청 상한 및 MCP 읽기 감사 로그', () => {
  it('isAllowedClientId 는 허용 출처라도 쿼리 문자열이 붙은 주소를 거부한다', () => {
    const origins = ['https://claude.ai', 'https://orca.dev']
    expect(isAllowedClientId('https://claude.ai/oauth/client.json', origins)).toBe(true)
    expect(isAllowedClientId('https://claude.ai/oauth/client.json?bust=1', origins)).toBe(false)
  })

  it('OAuthGrants.createRequest 는 대기 요청을 50개로 제한해 오래된 요청을 비운다', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'memo-oauth-cap-'))
    try {
      const grants = new OAuthGrants(dir)
      await grants.init()
      const ids: string[] = []
      for (let i = 0; i < 60; i++) {
        ids.push(grants.createRequest({
          clientId: 'https://claude.ai/oauth/client.json',
          clientHost: 'claude.ai',
          redirectUri: 'https://claude.ai/api/mcp/auth_callback',
          state: null,
          codeChallenge: 'a'.repeat(43),
          scope: 'memo',
          resource: 'https://memo.jun-devlog.win/mcp',
        }))
      }
      expect(grants.getRequest(ids[0]!)).toBeNull()
      expect(grants.getRequest(ids[59]!)).not.toBeNull()
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('MCP 읽기 도구(list_memos·read_memo·search_memos)도 본문 없이 logTool 감사 로그를 남긴다', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'memo-mcp-audit-'))
    try {
      const store = new MemoStore(dir)
      await store.init()
      const created = await store.create({ folder: '', title: '비밀 메모', content: 'TOP_SECRET_BODY_DO_NOT_LOG', date: null, dateEnd: null, tags: [] })
      const logs: Record<string, unknown>[] = []
      const server = buildMcpServer({ store, client: 'claude.ai', logTool: (e) => logs.push(e) })
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
      const client = new Client({ name: 'test', version: '1.0.0' })
      await server.connect(serverTransport)
      await client.connect(clientTransport)

      await client.callTool({ name: 'list_memos', arguments: {} })
      await client.callTool({ name: 'read_memo', arguments: { id: created.id } })
      await client.callTool({ name: 'search_memos', arguments: { query: '비밀' } })

      expect(logs.map((l) => `${l.tool}:${l.mode}`)).toEqual(['list_memos:read', 'read_memo:read', 'search_memos:read'])
      expect(JSON.stringify(logs)).not.toContain('TOP_SECRET_BODY_DO_NOT_LOG')
      await client.close()
      await server.close()
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})
