import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { MemoError } from '../memo/errors'
import { MemoStore } from '../memo/store'
import { matchesIfNoneMatch, memoEtag } from './etag'

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])

describe('matchesIfNoneMatch', () => {
  it('정확 일치·약한 ETag(W/)·복수 목록·와일드카드를 처리한다', () => {
    expect(matchesIfNoneMatch(undefined, '"abc"')).toBe(false)
    expect(matchesIfNoneMatch('', '"abc"')).toBe(false)
    expect(matchesIfNoneMatch('*', '"abc"')).toBe(true)
    expect(matchesIfNoneMatch('"abc"', '"abc"')).toBe(true)
    expect(matchesIfNoneMatch('W/"abc"', '"abc"')).toBe(true)
    expect(matchesIfNoneMatch('"abc"', 'W/"abc"')).toBe(true)
    expect(matchesIfNoneMatch('"other", W/"abc"', '"abc"')).toBe(true)
    expect(matchesIfNoneMatch('"other", "nope"', '"abc"')).toBe(false)
    expect(matchesIfNoneMatch('abc', '"abc"')).toBe(false)
  })
})

describe('HTTP ETag · If-None-Match 304 핸들러', () => {
  let root: string
  let store: MemoStore
  let reqHeaders: Record<string, string | undefined>
  let resHeaders: Record<string, string | number>
  let resStatus: number | null
  let routeParams: Record<string, string>
  let queryParams: Record<string, string>
  let streamOpened: boolean

  let getMemoHandler: (event: object) => Promise<unknown>
  let headMemoHandler: (event: object) => Promise<unknown>
  let extImageHandler: (event: object) => Promise<unknown>

  beforeAll(async () => {
    vi.stubGlobal('defineMemoHandler', <T>(handler: (event: object, s: MemoStore) => Promise<T>) => {
      return async (event: object) => {
        try {
          return await handler(event, store)
        } catch (error) {
          if (error instanceof MemoError) {
            const err = new Error(error.message) as Error & { statusCode: number; data: Record<string, unknown> }
            err.statusCode = error.status
            err.data = { code: error.code, message: error.message, ...error.extra }
            throw err
          }
          throw error
        }
      }
    })
    vi.stubGlobal('memoIdParam', () => routeParams.id!)
    vi.stubGlobal('queryString', (_event: object, key: string) => queryParams[key] ?? '')
    vi.stubGlobal('getRequestHeader', (_event: object, name: string) => reqHeaders[name.toLowerCase()])
    vi.stubGlobal('setResponseHeader', (_event: object, name: string, value: string | number) => {
      resHeaders[name.toLowerCase()] = value
    })
    vi.stubGlobal('setResponseHeaders', (_event: object, headers: Record<string, string | number>) => {
      for (const [k, v] of Object.entries(headers)) resHeaders[k.toLowerCase()] = v
    })
    vi.stubGlobal('sendNoContent', (_event: object, code = 204) => {
      resStatus = code
      return null
    })
    vi.stubGlobal('sendStream', (_event: object, stream: { destroy?: () => void }) => {
      streamOpened = true
      stream.destroy?.()
      return 'STREAM'
    })
    vi.stubGlobal('memoEtag', memoEtag)
    vi.stubGlobal('matchesIfNoneMatch', matchesIfNoneMatch)

    getMemoHandler = (await import('../api/memos/[id].get')).default as unknown as (event: object) => Promise<unknown>
    headMemoHandler = (await import('../api/memos/[id].head')).default as unknown as (event: object) => Promise<unknown>
    extImageHandler = (await import('../api/ext/[id]/image.get')).default as unknown as (event: object) => Promise<unknown>
  })

  afterAll(() => {
    vi.unstubAllGlobals()
  })

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'memo-etag-'))
    store = new MemoStore(root)
    await store.init()
    resetHttp()
  })

  afterEach(async () => {
    await rm(root, { recursive: true, force: true })
  })

  function resetHttp(ifNoneMatch?: string) {
    reqHeaders = ifNoneMatch ? { 'if-none-match': ifNoneMatch } : {}
    resHeaders = {}
    resStatus = null
    streamOpened = false
  }

  it('GET /api/memos/:id 와 HEAD /api/memos/:id 는 ETag 를 내려주고 조건부 요청에서 304 를 반환한다', async () => {
    await store.createFolder('', '보관')
    const memo = await store.create({ title: '조건부', content: '본문', folder: '', date: null, dateEnd: null })
    routeParams = { id: memo.id }

    // 일반 GET 요청은 기존 200 응답과 100% 동일한 Memo 본문 + ETag 헤더
    const first = await getMemoHandler({})
    expect(resStatus).toBeNull()
    expect(first).toEqual(memo)
    const etag = String(resHeaders.etag)
    expect(etag).toMatch(new RegExp(`^"${memo.version}-[0-9a-f]{16}"$`))

    // 일치하는 If-None-Match (강한/약한 비교 모두) → 304
    resetHttp(etag)
    expect(await getMemoHandler({})).toBeNull()
    expect(resStatus).toBe(304)
    expect(resHeaders.etag).toBe(etag)

    resetHttp(`W/${etag}`)
    expect(await getMemoHandler({})).toBeNull()
    expect(resStatus).toBe(304)

    // HEAD 요청도 200 / 304 를 정상 지원
    resetHttp()
    expect(await headMemoHandler({})).toBeNull()
    expect(resStatus).toBe(200)
    expect(resHeaders.etag).toBe(etag)

    resetHttp(etag)
    expect(await headMemoHandler({})).toBeNull()
    expect(resStatus).toBe(304)

    // 본문 수정 후 이전 ETag → 200 + 새 ETag
    const updated = await store.update(memo.id, { title: '조건부', content: '수정 본문', date: null, dateEnd: null, baseVersion: memo.version })
    resetHttp(etag)
    const afterEdit = await getMemoHandler({})
    expect(resStatus).toBeNull()
    expect(afterEdit).toEqual(updated)
    const etag2 = String(resHeaders.etag)
    expect(etag2).not.toBe(etag)

    // version 은 그대로지만 폴더 이동·공개 변경 시에도 ETag 가 바뀌어 200 으로 최신 상태를 반환한다
    await store.move(memo.id, '보관')
    resetHttp(etag2)
    const afterMove = await getMemoHandler({})
    expect(resStatus).toBeNull()
    expect(afterMove).toMatchObject({ folder: '보관' })
    const etag3 = String(resHeaders.etag)
    expect(etag3).not.toBe(etag2)

    await store.setPublic(memo.id, true)
    resetHttp(etag3)
    const afterPublic = await getMemoHandler({})
    expect(resStatus).toBeNull()
    expect(afterPublic).toMatchObject({ public: true })
    expect(resHeaders.etag).not.toBe(etag3)
  })

  it('공개 이미지는 private, no-cache + ULID ETag / 304 를 지원하고 비공개 전환 즉시 404 를 반환한다', async () => {
    await store.createFolder('', '여행')
    const memo = await store.create({ title: '사진', content: '', folder: '여행', date: null, dateEnd: null })
    const { src } = await store.saveImage(memo.id, PNG)
    const opened = await store.get(memo.id)
    await store.update(memo.id, { title: '사진', content: `![](${src})`, date: null, dateEnd: null, baseVersion: opened.version })
    await store.setPublic(memo.id, true)

    routeParams = { id: memo.id }
    queryParams = { src }

    // 첫 요청: 200 + private, no-cache + ULID 기반 ETag + 스트림
    const first = await extImageHandler({})
    expect(first).toBe('STREAM')
    expect(streamOpened).toBe(true)
    expect(resHeaders['cache-control']).toBe('private, no-cache')
    expect(resHeaders['x-content-type-options']).toBe('nosniff')
    expect(resHeaders['content-type']).toBe('image/png')
    expect(resHeaders['content-length']).toBe(PNG.byteLength)
    const etag = String(resHeaders.etag)
    expect(etag).toBe(`"${src.slice('assets/'.length)}"`)

    // 일치하는 If-None-Match → 304 (스트림 열지 않음)
    resetHttp(etag)
    expect(await extImageHandler({})).toBeNull()
    expect(resStatus).toBe(304)
    expect(streamOpened).toBe(false)
    expect(resHeaders['cache-control']).toBe('private, no-cache')
    expect(resHeaders.etag).toBe(etag)

    // 약한 ETag 비교도 304
    resetHttp(`W/${etag}`)
    expect(await extImageHandler({})).toBeNull()
    expect(resStatus).toBe(304)
    expect(streamOpened).toBe(false)

    // 불일치 If-None-Match → 200
    resetHttp('"01DIFFERENT000000000000000.png"')
    expect(await extImageHandler({})).toBe('STREAM')
    expect(resStatus).toBeNull()
    expect(streamOpened).toBe(true)

    // 개별 공개 해제 → 일치하는 If-None-Match 를 보내도 즉시 404 (절대 304 반환 금지)
    await store.setPublic(memo.id, false)
    resetHttp(etag)
    await expect(extImageHandler({})).rejects.toMatchObject({ statusCode: 404 })
    expect(streamOpened).toBe(false)

    // 폴더 공개 → 다시 304 정상 동작, 폴더 공개 해제 즉시 404
    await store.setFolderPublic('여행', true)
    resetHttp(etag)
    expect(await extImageHandler({})).toBeNull()
    expect(resStatus).toBe(304)

    await store.setFolderPublic('여행', false)
    resetHttp(etag)
    await expect(extImageHandler({})).rejects.toMatchObject({ statusCode: 404 })
  })
})
