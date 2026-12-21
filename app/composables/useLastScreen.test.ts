import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MemoMeta, TreeResponse } from '#shared/types/memo'
import { LAST_SCREEN_KEY, screenScope } from '../utils/last-screen'
import { createSessionTree } from '../utils/session-tree'
import { useLastScreen } from './useLastScreen'

function testTree(memos: Array<Partial<MemoMeta> & Pick<MemoMeta, 'id'>>): TreeResponse {
  return {
    folders: [], orders: {},
    memos: memos.map((memo) => ({
      path: '', folder: '', title: '', created: null, updated: null, date: null, dateEnd: null,
      tags: [], done: null, priority: 'medium', public: false, unreadable: false, ...memo,
    })),
  }
}

describe('마지막 화면 저장소와 비동기 검증', () => {
  let session: { value: unknown }
  let storage: Map<string, string>
  let states: Map<string, { value: unknown }>
  let treeRef: { value: TreeResponse | null }
  let fetchTree: ReturnType<typeof vi.fn<() => Promise<TreeResponse>>>
  let shared: ReturnType<typeof createSessionTree>
  beforeEach(() => {
    session = { value: { id: 'one', user: { owner: true }, loggedInAt: 100 } }
    storage = new Map()
    states = new Map()
    treeRef = { value: null }
    fetchTree = vi.fn<() => Promise<TreeResponse>>().mockResolvedValue(testTree([{ id: 'a', tags: ['work'], unreadable: false }]))
    shared = createSessionTree({
      scope: () => screenScope(session.value),
      tree: () => treeRef.value,
      setTree: (next) => { treeRef.value = next },
      setError: () => {},
      fetch: () => fetchTree(),
      message: () => '목록 오류',
    })
    vi.stubGlobal('useState', (key: string, init: () => unknown) => {
      if (!states.has(key)) states.set(key, { value: init() })
      return states.get(key)
    })
    vi.stubGlobal('useUserSession', () => ({ session }))
    vi.stubGlobal('useMemoTree', () => ({ ...shared, tree: treeRef }))
    vi.stubGlobal('$fetch', fetchTree)
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
      removeItem: (key: string) => storage.delete(key),
    })
  })
  afterEach(() => vi.unstubAllGlobals())

  it('검증된 화면만 저장하고 다른 화면 방문은 마지막 허용 화면을 유지한다', async () => {
    const last = useLastScreen()
    await last.remember('/m/a', () => true)
    expect(await last.restore()).toBe('/m/a')
    expect(fetchTree).toHaveBeenCalledTimes(1)
    await last.remember('/ai', () => true)
    expect(await last.restore()).toBe('/m/a')
    await last.remember('/m/deleted', () => true)
    expect(await last.restore()).toBe('/m/a')
  })

  it('콜드 스타트에서 마지막 화면이 /m/:id 이면 /api/tree 완료를 기다리지 않고 즉시 진입 경로를 반환한다', async () => {
    let resolveTree!: (tree: TreeResponse) => void
    fetchTree.mockImplementationOnce(() => new Promise<TreeResponse>((done) => { resolveTree = done }))
    storage.set(LAST_SCREEN_KEY, JSON.stringify({ version: 1, scope: screenScope(session.value), path: '/m/a' }))

    const last = useLastScreen()
    // tree 가 아직 로딩되지 않았어도 /m/a 로 즉시 복원한다 (워터폴 제거)
    expect(await last.restore()).toBe('/m/a')
    expect(fetchTree).not.toHaveBeenCalled()

    // 정상 조회된 메모는 홈으로 복귀하지 않고 저장값을 유지한다
    expect(last.resolveRestoredMemo('a', { status: null, unreadable: false })).toBe(false)
    expect(storage.has(LAST_SCREEN_KEY)).toBe(true)

    // 필요 시 병렬 /api/tree 도 독립적으로 동작한다
    const treeLoading = shared.ensure()
    await Promise.resolve()
    resolveTree(testTree([{ id: 'a', tags: ['work'], unreadable: false }]))
    await treeLoading
  })

  it('콜드 스타트 복원 메모가 404 또는 읽기 불가이면 저장값을 지우고 홈 복귀(true)를 반환한다', async () => {
    const last = useLastScreen()
    const scope = screenScope(session.value)!

    storage.set(LAST_SCREEN_KEY, JSON.stringify({ version: 1, scope, path: '/m/deleted' }))
    expect(await last.restore()).toBe('/m/deleted')
    expect(last.resolveRestoredMemo('deleted', { status: 404 })).toBe(true)
    expect(storage.size).toBe(0)

    storage.set(LAST_SCREEN_KEY, JSON.stringify({ version: 1, scope, path: '/m/broken' }))
    expect(await last.restore()).toBe('/m/broken')
    expect(last.resolveRestoredMemo('broken', { status: null, unreadable: true })).toBe(true)
    expect(storage.size).toBe(0)
  })

  it('직접 방문한 /m/:id 의 404 와 일시적 500 오류에서는 홈 복귀하지 않는다', async () => {
    const last = useLastScreen()
    const scope = screenScope(session.value)!

    // restore 를 거치지 않은 직접 진입
    expect(last.resolveRestoredMemo('deleted', { status: 404 })).toBe(false)

    // 일시적 서버 오류(500)는 저장값을 지우지 않고 재시도 화면을 유지한다
    storage.set(LAST_SCREEN_KEY, JSON.stringify({ version: 1, scope, path: '/m/a' }))
    expect(await last.restore()).toBe('/m/a')
    expect(last.resolveRestoredMemo('a', { status: 500 })).toBe(false)
    expect(storage.has(LAST_SCREEN_KEY)).toBe(true)
  })

  it('늦게 도착한 복원 404 가 새 화면 또는 새 세션의 저장값을 지우지 않는다', async () => {
    const last = useLastScreen()
    const scope = screenScope(session.value)!
    storage.set(LAST_SCREEN_KEY, JSON.stringify({ version: 1, scope, path: '/m/deleted' }))
    expect(await last.restore()).toBe('/m/deleted')

    await last.remember('/calendar', () => true)
    const newer = storage.get(LAST_SCREEN_KEY)
    expect(last.resolveRestoredMemo('deleted', { status: 404 })).toBe(true)
    expect(storage.get(LAST_SCREEN_KEY)).toBe(newer)
  })

  it('삭제·권한 변경·서버 검증 실패 시 저장을 지우고 기본 화면으로 돌아간다', async () => {
    const last = useLastScreen()
    await last.remember('/tags?tag=work', () => true)
    fetchTree.mockRejectedValue(new Error('403'))
    await shared.refresh()
    expect(await last.restore()).toBeNull()
    expect(storage.size).toBe(0)
  })

  it.each([
    ['/m/deleted', { id: 'a', tags: ['work'], unreadable: false }],
    ['/m/a', { id: 'a', tags: ['work'], unreadable: true }],
    ['/tags?tag=missing', { id: 'a', tags: ['work'], unreadable: false }],
    ['/tags?tag=work', { id: 'a', tags: ['work'], unreadable: true }],
  ])('트리가 이미 로드된 상태에서는 사용할 수 없는 %s 화면을 즉시 거절한다', async (path, memo) => {
    storage.set(LAST_SCREEN_KEY, JSON.stringify({ version: 1, scope: screenScope(session.value), path }))
    fetchTree.mockResolvedValue(testTree([memo]))
    await shared.ensure()
    expect(await useLastScreen().restore()).toBeNull()
    expect(storage.size).toBe(0)
  })

  it('태그 복원·사이드바·연속 화면 저장이 같은 진행 중인 조회를 기다린다', async () => {
    let resolve!: (tree: TreeResponse) => void
    fetchTree.mockImplementationOnce(() => new Promise<TreeResponse>((done) => { resolve = done }))
    storage.set(LAST_SCREEN_KEY, JSON.stringify({ version: 1, scope: screenScope(session.value), path: '/tags?tag=work' }))
    const last = useLastScreen()
    const restoring = last.restore()
    const sidebar = shared.ensure()
    const remembering = last.remember('/m/a', () => true)
    await Promise.resolve()
    expect(fetchTree).toHaveBeenCalledTimes(1)
    resolve(testTree([{ id: 'a', tags: ['work'], unreadable: false }]))
    await Promise.all([sidebar, remembering])
    expect(await restoring).toBe('/tags?tag=work')
    expect(await last.restore()).toBe('/m/a')
    expect(fetchTree).toHaveBeenCalledTimes(1)
  })

  it('로그아웃·세션 전환 시 이전 화면이 복원되지 않는다', async () => {
    const last = useLastScreen()
    await last.remember('/m/a', () => true)
    session.value = { id: 'two', user: { owner: true }, loggedInAt: 200 }
    expect(await last.restore()).toBeNull()
    expect(storage.size).toBe(0)
    await last.remember('/todo', () => true)
    session.value = null
    await last.remember('/todo', () => true)
    expect(storage.size).toBe(0)
  })

  it('이전 세션의 늦은 태그 복원 실패가 새 세션의 저장 화면을 지우지 않는다', async () => {
    let resolve!: (tree: TreeResponse) => void
    fetchTree.mockImplementationOnce(() => new Promise<TreeResponse>((done) => { resolve = done }))
    storage.set(LAST_SCREEN_KEY, JSON.stringify({ version: 1, scope: screenScope(session.value), path: '/tags?tag=work' }))
    const last = useLastScreen()
    const restoring = last.restore()
    await Promise.resolve()
    session.value = { id: 'two', user: { owner: true }, loggedInAt: 200 }
    await last.remember('/calendar', () => true)
    const newer = storage.get(LAST_SCREEN_KEY)
    resolve(testTree([{ id: 'a', tags: ['work'], unreadable: false }]))
    expect(await restoring).toBeNull()
    expect(storage.get(LAST_SCREEN_KEY)).toBe(newer)
    expect(await last.restore()).toBe('/calendar')
  })

  it('같은 세션에서도 늦은 태그 복원 실패가 새 화면의 저장값을 지우지 않는다', async () => {
    let resolve!: (tree: TreeResponse) => void
    fetchTree.mockImplementationOnce(() => new Promise<TreeResponse>((done) => { resolve = done }))
    storage.set(LAST_SCREEN_KEY, JSON.stringify({ version: 1, scope: screenScope(session.value), path: '/tags?tag=missing' }))
    const last = useLastScreen()
    const restoring = last.restore()
    await Promise.resolve()
    await last.remember('/calendar', () => true)
    const newer = storage.get(LAST_SCREEN_KEY)
    resolve(testTree([{ id: 'a', tags: ['work'], unreadable: false }]))
    expect(await restoring).toBeNull()
    expect(storage.get(LAST_SCREEN_KEY)).toBe(newer)
    expect(await last.restore()).toBe('/calendar')
  })

  it('늦게 끝난 이전 화면/이전 세션 검증은 새 상태를 덮지 않는다', async () => {
    let resolve!: (tree: TreeResponse) => void
    fetchTree.mockImplementationOnce(() => new Promise<TreeResponse>((done) => { resolve = done }))
    const last = useLastScreen()
    const old = last.remember('/m/a', () => false)
    await last.remember('/calendar', () => true)
    await Promise.resolve()
    resolve(testTree([{ id: 'a', unreadable: false }]))
    await old
    expect(await last.restore()).toBe('/calendar')
    fetchTree.mockImplementationOnce(() => new Promise<TreeResponse>((done) => { resolve = done }))
    const refresh = shared.refresh()
    const priorSession = last.remember('/m/a', () => true)
    await Promise.resolve()
    session.value = { id: 'two', user: { owner: true }, loggedInAt: 200 }
    resolve(testTree([{ id: 'a', unreadable: false }]))
    await priorSession
    await refresh
    expect(storage.get(LAST_SCREEN_KEY)).not.toContain('owner:two')
  })

  it('브라우저 저장소가 차단되어도 현재 이동은 실패하지 않는다', async () => {
    vi.stubGlobal('localStorage', {
      getItem: () => { throw new Error('blocked') },
      setItem: () => { throw new Error('quota') },
      removeItem: () => { throw new Error('blocked') },
    })
    const last = useLastScreen()
    await expect(last.remember('/todo', () => true)).resolves.toBeUndefined()
    await expect(last.restore()).resolves.toBeNull()
    expect(() => last.forget()).not.toThrow()
  })
})
