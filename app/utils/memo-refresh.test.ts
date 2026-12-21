import { describe, expect, it, vi } from 'vitest'
import type { Memo } from '#shared/types/memo'
import { checkActiveMemoRefresh, createMemoEtagStore, createMemoRefresh } from './memo-refresh'
import type { MemoRawFetcher, MemoRefreshState } from './memo-refresh'

function deferred() {
  let resolve!: (value: boolean) => void
  const promise = new Promise<boolean>(done => { resolve = done })
  return { promise, resolve }
}
function fixture() {
  let scope: string | null = 'owner-session'
  let online = true
  let visible = true
  let time = 100_000
  let state: MemoRefreshState = { status: 'idle', refreshedAt: null }
  const active = vi.fn<(manual: boolean) => Promise<boolean>>().mockResolvedValue(true)
  const tree = vi.fn<() => Promise<boolean>>().mockResolvedValue(true)
  const controller = createMemoRefresh({ scope: () => scope, online: () => online, visible: () => visible, now: () => time, refreshActive: active, refreshTree: tree, setState: value => { state = value }, message: () => '통신 실패' })
  return { ...controller, active, tree, get state() { return state }, session: (next: string | null) => { scope = next; controller.reset() }, offline: () => { online = false }, hide: () => { visible = false }, advance: () => { time += 31_000 } }
}
describe('화면 새로고침과 복귀 동기화', () => {
  it('직접 갱신은 열린 메모 저장·조회 후 목록을 갱신한다', async () => {
    const f = fixture()
    expect(await f.refresh(true)).toBe(true)
    expect(f.active).toHaveBeenCalledWith(true)
    expect(f.tree.mock.invocationCallOrder[0]).toBeGreaterThan(f.active.mock.invocationCallOrder[0]!)
    expect(f.state).toEqual({ status: 'idle', refreshedAt: 100_000 })
  })
  it('현재 입력 저장에 실패하면 목록 갱신과 성공 표시를 하지 않는다', async () => {
    const f = fixture(); f.active.mockResolvedValue(false)
    expect(await f.refresh(true)).toBe(false)
    expect(f.tree).not.toHaveBeenCalled()
    expect(f.state.status).toBe('error')
  })
  it('복귀 이벤트는 진행 중 요청을 공유하고 짧은 간격의 재조회를 합친다', async () => {
    const f = fixture(); const pending = deferred(); f.tree.mockReturnValueOnce(pending.promise)
    const first = f.refresh(); const second = f.refresh()
    expect(first).toBe(second)
    pending.resolve(true); await first
    await f.refresh(); expect(f.tree).toHaveBeenCalledTimes(1)
    f.advance(); await f.refresh(); expect(f.tree).toHaveBeenCalledTimes(2)
  })
  it('진행 중 자동 확인 뒤 직접 새로고침은 저장을 포함해 별도로 실행한다', async () => {
    const f = fixture(); const pending = deferred(); f.tree.mockReturnValueOnce(pending.promise)
    const automatic = f.refresh(); const manual = f.refresh(true)
    pending.resolve(true); await Promise.all([automatic, manual])
    expect(f.active.mock.calls.map(([manual]) => manual)).toEqual([false, true])
  })
  it('숨은 화면·오프라인·로그아웃에서는 불필요한 조회를 시작하지 않는다', async () => {
    const f = fixture(); f.hide(); expect(await f.refresh()).toBe(false)
    f.offline(); expect(await f.refresh(true)).toBe(false); expect(f.state.status).toBe('offline')
    f.session(null); expect(await f.refresh(true)).toBe(false)
    expect(f.tree).not.toHaveBeenCalled(); expect(f.active).not.toHaveBeenCalled()
  })
  it('로그인 변경 뒤 오래된 완료는 갱신 시각이나 새 상태를 덮지 않는다', async () => {
    const f = fixture(); const pending = deferred(); f.tree.mockReturnValueOnce(pending.promise)
    const automatic = f.refresh(); await Promise.resolve(); await Promise.resolve()
    const manual = f.refresh(true); f.session('new-owner-session')
    pending.resolve(true); await Promise.all([automatic, manual])
    expect(f.state).toEqual({ status: 'idle', refreshedAt: null })
    expect(f.active).toHaveBeenCalledTimes(1)
  })
  it('실패는 성공 시각을 만들지 않고 다음 직접 요청으로 복구한다', async () => {
    const f = fixture(); f.tree.mockResolvedValueOnce(false)
    expect(await f.refresh(true)).toBe(false)
    expect(f.state.refreshedAt).toBeNull()
    expect(await f.refresh(true)).toBe(true)
    expect(f.state.status).toBe('idle')
  })
})

function sampleMemo(patch: Partial<Memo> = {}): Memo {
  return {
    id: 'm-etag',
    path: '메모.md',
    folder: '',
    title: '메모',
    content: '본문',
    version: 'v1',
    created: null,
    updated: null,
    date: null,
    dateEnd: null,
    tags: [],
    done: null,
    priority: 'medium',
    public: false,
    unreadable: false,
    ...patch,
  }
}

function headersOf(entries: Record<string, string> = {}) {
  const lower = new Map(Object.entries(entries).map(([k, v]) => [k.toLowerCase(), v]))
  return { get: (name: string) => lower.get(name.toLowerCase()) ?? null }
}

describe('ETag 조건부 리프레시와 editRevision 가드', () => {
  it('초기 로드에서 ETag 를 저장하고 리프레시 요청에 If-None-Match 를 실어 304 면 즉시 종료한다', async () => {
    const etags = createMemoEtagStore()
    const rawFetch = vi.fn<MemoRawFetcher>()
      .mockResolvedValueOnce({ status: 200, headers: headersOf({ etag: '"v1-abc"' }), _data: sampleMemo() })
      .mockResolvedValueOnce({ status: 304, headers: headersOf({ etag: '"v1-abc"' }) })

    const loaded = await etags.fetchFull('m-etag', rawFetch)
    expect(loaded.version).toBe('v1')
    expect(etags.get('m-etag')).toBe('"v1-abc"')

    const checked = await checkActiveMemoRefresh({
      id: 'm-etag',
      version: 'v1',
      folder: '',
      getEditRevision: () => 0,
      isStillValid: () => true,
      etags,
      rawFetch,
    })
    expect(checked).toEqual({ kind: 'not-modified' })
    expect(rawFetch.mock.calls[1]?.[1]?.headers).toEqual({ 'If-None-Match': '"v1-abc"' })
  })

  it('서버가 etag 헤더를 보내지 않는 구버전(main) 200 응답에서도 호환 동작한다', async () => {
    const etags = createMemoEtagStore()
    const rawFetch = vi.fn<MemoRawFetcher>()
      .mockResolvedValueOnce({ status: 200, headers: headersOf(), _data: sampleMemo() })
      .mockResolvedValueOnce({ status: 200, headers: headersOf(), _data: sampleMemo() })

    await etags.fetchFull('m-etag', rawFetch)
    expect(etags.get('m-etag')).toBeNull()

    const checked = await checkActiveMemoRefresh({
      id: 'm-etag',
      version: 'v1',
      folder: '',
      getEditRevision: () => 0,
      isStillValid: () => true,
      etags,
      rawFetch,
    })
    expect(checked).toEqual({ kind: 'unchanged' })
    expect(rawFetch.mock.calls[1]?.[1]?.headers).toBeUndefined()
  })

  it('원격 변경 감지 시 로드된 버전의 ETag 를 덮지 않아 수동 새로고침에서도 200 으로 새 내용을 받는다', async () => {
    const etags = createMemoEtagStore()
    const v2 = sampleMemo({ version: 'v2', content: '원격 수정' })
    const rawFetch = vi.fn<MemoRawFetcher>()
      .mockResolvedValueOnce({ status: 200, headers: headersOf({ etag: '"v1-aaa"' }), _data: sampleMemo() })
      .mockResolvedValueOnce({ status: 200, headers: headersOf({ etag: '"v2-bbb"' }), _data: v2 })
      .mockResolvedValueOnce({ status: 200, headers: headersOf({ etag: '"v2-bbb"' }), _data: v2 })

    await etags.fetchFull('m-etag', rawFetch)
    const bg = await checkActiveMemoRefresh({
      id: 'm-etag',
      version: 'v1',
      folder: '',
      getEditRevision: () => 0,
      isStillValid: () => true,
      etags,
      rawFetch,
    })
    expect(bg).toEqual({ kind: 'changed', memo: v2 })
    // 아직 화면에 v2 를 반영하지 않았으므로 ETag 는 v1 상태로 유지된다
    expect(etags.get('m-etag')).toBe('"v1-aaa"')

    const manual = await checkActiveMemoRefresh({
      id: 'm-etag',
      version: 'v1',
      folder: '',
      getEditRevision: () => 0,
      isStillValid: () => true,
      etags,
      rawFetch,
    })
    expect(manual).toEqual({ kind: 'changed', memo: v2 })
    expect(rawFetch.mock.calls[2]?.[1]?.headers).toEqual({ 'If-None-Match': '"v1-aaa"' })
  })

  it('저장 성공 및 이름 변경 시 기존 ETag 를 무효화하고 요청 중 editRevision 이 증가하면 stale 을 반환한다', async () => {
    const etags = createMemoEtagStore()
    etags.set('p:old.md', '"v1-old"')
    etags.onSaved('01NEWID', 'p:old.md')
    expect(etags.get('p:old.md')).toBeNull()
    expect(etags.get('01NEWID')).toBeNull()

    etags.onSaved('01NEWID', undefined, '"v2-new"')
    expect(etags.get('01NEWID')).toBe('"v2-new"')

    let editRevision = 3
    let resolveFetch!: (value: { status: number; headers: { get: (k: string) => string | null } }) => void
    const rawFetch = vi.fn<MemoRawFetcher>(() => new Promise((resolve) => { resolveFetch = resolve }))
    const checking = checkActiveMemoRefresh({
      id: '01NEWID',
      version: 'v2',
      folder: '',
      getEditRevision: () => editRevision,
      isStillValid: (requested) => requested === editRevision,
      etags,
      rawFetch,
    })
    // 조회 중 사용자가 입력해 editRevision 이 증가한다
    editRevision++
    resolveFetch({ status: 304, headers: headersOf({ etag: '"v2-new"' }) })
    expect(await checking).toEqual({ kind: 'stale' })

    etags.clear()
    expect(etags.get('01NEWID')).toBeNull()
  })
})
