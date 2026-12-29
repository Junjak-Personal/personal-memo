import type { Readable } from 'node:stream'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { DOWNLOAD_TTL_MS, ImageDownloads } from '../../../mcp/downloads'
import { MemoStore } from '../../../memo/store'

const PNG_1X1 = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53, 0xde,
])
const JPG_ORIG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01])

let root = ''
let store: MemoStore
let now = 1_700_000_000_000
let downloads: ImageDownloads
let activeFamilies = new Set<string>()
let demoMode = false
let tokenParam = ''
let statusCode = 200
let responseHeaders: Record<string, string | number> = {}
let streamed: Readable | null = null
let handle: typeof import('./[token].get').default

async function readStreamBytes(stream: Readable) {
  const chunks: Buffer[] = []
  for await (const chunk of stream) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
  return new Uint8Array(Buffer.concat(chunks))
}

function makeEvent() {
  return {
    node: {
      req: {
        headers: { 'user-agent': 'curl/8.0' },
        socket: { remoteAddress: '127.0.0.1' },
      },
    },
  } as unknown as Parameters<typeof handle>[0]
}

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'memo-mcp-dl-route-'))
  await mkdir(join(root, 'memos'))
  store = new MemoStore(join(root, 'memos'))
  await store.init()

  vi.stubGlobal('defineEventHandler', <T>(handler: T) => handler)
  vi.stubGlobal('getRouterParam', () => tokenParam)
  vi.stubGlobal('setResponseStatus', (_event: object, status: number) => { statusCode = status })
  vi.stubGlobal('setResponseHeader', (_event: object, name: string, value: string | number) => {
    responseHeaders[name.toLowerCase()] = value
  })
  vi.stubGlobal('setResponseHeaders', (_event: object, headers: Record<string, string | number>) => {
    for (const [k, v] of Object.entries(headers)) responseHeaders[k.toLowerCase()] = v
  })
  vi.stubGlobal('sendStream', (_event: object, stream: Readable) => {
    streamed = stream
    return stream
  })
  vi.stubGlobal('useRuntimeConfig', () => ({ demoMode }))
  vi.stubGlobal('createError', (opts: { statusCode: number; statusMessage?: string; message?: string }) =>
    Object.assign(new Error(opts.message ?? opts.statusMessage ?? 'error'), opts),
  )
  vi.stubGlobal('useImageDownloads', () => downloads)
  vi.stubGlobal('useMemoStore', async () => store)
  vi.stubGlobal('useOAuthGrants', async () => ({
    hasConnection: (family: string) => activeFamilies.has(family),
  }))

  handle = (await import('./[token].get')).default
})

afterAll(async () => {
  vi.unstubAllGlobals()
  await rm(root, { recursive: true, force: true })
})

beforeEach(() => {
  now = 1_700_000_000_000
  downloads = new ImageDownloads(() => now)
  activeFamilies = new Set(['fam-1'])
  demoMode = false
  delete process.env.MEMO_DEMO_MODE
  tokenParam = ''
  statusCode = 200
  responseHeaders = {}
  streamed = null
})

describe('GET /mcp/downloads/:token', () => {
  it('유효한 1회용 토큰으로 이미지를 스트리밍하고 보안 헤더·감사 로그를 남기며 두 번째 요청은 404로 거절한다', async () => {
    const memo = await store.create({ folder: '', title: '비공개 메모', content: '', date: null, dateEnd: null })
    const saved = await store.saveImage(memo.id, PNG_1X1)
    const { token } = downloads.create({
      memoId: memo.id,
      relPath: saved.src,
      original: false,
      family: 'fam-1',
      client: 'orca.dev',
    })

    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {})
    try {
      tokenParam = token
      await handle(makeEvent())
      expect(statusCode).toBe(200)
      expect(responseHeaders['cache-control']).toBe('no-store')
      expect(responseHeaders['x-content-type-options']).toBe('nosniff')
      expect(responseHeaders['content-type']).toBe('image/png')
      expect(responseHeaders['content-length']).toBe(PNG_1X1.byteLength)
      expect(responseHeaders['x-memo-original']).toBeUndefined()
      expect(streamed).not.toBeNull()
      const bytes = await readStreamBytes(streamed!)
      expect(bytes).toEqual(PNG_1X1)

      const auditCall = infoSpy.mock.calls.find(call => String(call[0]).includes('"event":"mcp.tool"'))
      expect(auditCall).toBeDefined()
      expect(JSON.parse(String(auditCall?.[0]))).toMatchObject({
        event: 'mcp.tool',
        tool: 'download_image',
        mode: 'read',
        client: 'orca.dev',
        memoId: memo.id,
        original: false,
        bytes: PNG_1X1.byteLength,
      })
    } finally {
      infoSpy.mockRestore()
    }

    // 1회용 토큰 소비 확인 — 두 번째 호출은 404
    statusCode = 200
    responseHeaders = {}
    const second = await handle(makeEvent())
    expect(statusCode).toBe(404)
    expect(second).toMatchObject({ error: expect.stringContaining('만료') })
  })

  it('original: true 이면 보관된 원본(.orig)을 우선 스트리밍하고 없으면 화면 이미지를 준다', async () => {
    const memo = await store.create({ folder: '', title: '원본 테스트', content: '', date: null, dateEnd: null })
    const withOrig = await store.saveImage(memo.id, PNG_1X1, JPG_ORIG)
    const withoutOrig = await store.saveImage(memo.id, PNG_1X1)

    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {})
    try {
      tokenParam = downloads.create({
        memoId: memo.id,
        relPath: withOrig.src,
        original: true,
        family: 'fam-1',
        client: 'claude.ai',
      }).token
      await handle(makeEvent())
      expect(statusCode).toBe(200)
      expect(responseHeaders['content-type']).toBe('image/jpeg')
      expect(responseHeaders['x-memo-original']).toBe('stored')
      expect(streamed).not.toBeNull()
      expect(await readStreamBytes(streamed!)).toEqual(JPG_ORIG)

      statusCode = 200
      responseHeaders = {}
      streamed = null
      tokenParam = downloads.create({
        memoId: memo.id,
        relPath: withoutOrig.src,
        original: true,
        family: 'fam-1',
        client: 'claude.ai',
      }).token
      await handle(makeEvent())
      expect(statusCode).toBe(200)
      expect(responseHeaders['content-type']).toBe('image/png')
      expect(responseHeaders['x-memo-original']).toBe('none')
      expect(streamed).not.toBeNull()
      expect(await readStreamBytes(streamed!)).toEqual(PNG_1X1)
    } finally {
      infoSpy.mockRestore()
    }
  })

  it('TTL 만료 토큰과 해지된 OAuth 연결의 토큰은 404로 거절한다', async () => {
    const memo = await store.create({ folder: '', title: '만료 테스트', content: '', date: null, dateEnd: null })
    const saved = await store.saveImage(memo.id, PNG_1X1)

    // TTL 만료
    const expired = downloads.create({
      memoId: memo.id,
      relPath: saved.src,
      original: false,
      family: 'fam-1',
      client: 'orca.dev',
    })
    now += DOWNLOAD_TTL_MS
    tokenParam = expired.token
    await handle(makeEvent())
    expect(statusCode).toBe(404)
    expect(responseHeaders['cache-control']).toBe('no-store')
    expect(responseHeaders['x-content-type-options']).toBe('nosniff')

    // OAuth family 해지
    statusCode = 200
    responseHeaders = {}
    const revoked = downloads.create({
      memoId: memo.id,
      relPath: saved.src,
      original: false,
      family: 'fam-revoked',
      client: 'orca.dev',
    })
    tokenParam = revoked.token
    await handle(makeEvent())
    expect(statusCode).toBe(404)
  })

  it('체험 모드(demoMode)에서는 403으로 차단한다', async () => {
    demoMode = true
    tokenParam = 'any-token'
    await expect(handle(makeEvent())).rejects.toMatchObject({ statusCode: 403, statusMessage: 'demo_mode_restricted' })
  })
})
