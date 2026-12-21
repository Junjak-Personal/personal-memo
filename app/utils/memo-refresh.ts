import type { Memo } from '#shared/types/memo'

export type MemoRefreshState =
  | { status: 'idle' | 'refreshing' | 'offline'; refreshedAt: number | null }
  | { status: 'error'; refreshedAt: number | null; message: string }

export interface MemoFetchRawResponse<T> {
  status: number
  headers: Pick<Headers, 'get'>
  _data?: T
}

export type MemoRawFetcher = (
  url: string,
  options?: { headers?: Record<string, string>; timeout?: number },
) => Promise<MemoFetchRawResponse<Memo>>

export type ConditionalMemoResult =
  | { status: 'not-modified'; etag: string | null }
  | { status: 'ok'; memo: Memo; etag: string | null }

/**
 * 메모별 최신 ETag 를 보관해 포커스·주기적 리프레시 요청에 If-None-Match 를 싣는다.
 * 서버가 아직 etag 를 보내지 않는 환경에서도 200 응답으로 동일하게 동작한다.
 */
export function createMemoEtagStore() {
  const etags = new Map<string, string>()

  function get(id: string): string | null {
    return etags.get(id) ?? null
  }

  function set(id: string, etag: string | null | undefined) {
    if (etag) etags.set(id, etag)
    else etags.delete(id)
  }

  function invalidate(id: string) {
    etags.delete(id)
  }

  function onSaved(savedId: string, previousId?: string, etag?: string | null) {
    if (previousId && previousId !== savedId) etags.delete(previousId)
    if (etag) etags.set(savedId, etag)
    else etags.delete(savedId)
  }

  function clear() {
    etags.clear()
  }

  async function fetchFull(id: string, rawFetch: MemoRawFetcher, timeout = 15_000): Promise<Memo> {
    const response = await rawFetch(`/api/memos/${encodeURIComponent(id)}`, { timeout })
    const memo = response._data
    if (!memo) throw new Error('메모 응답이 비어 있습니다')
    const etag = response.headers.get('etag')
    set(memo.id, etag)
    if (memo.id !== id) etags.delete(id)
    return memo
  }

  async function fetchConditional(id: string, rawFetch: MemoRawFetcher, timeout = 15_000): Promise<ConditionalMemoResult> {
    const currentEtag = get(id)
    const response = await rawFetch(`/api/memos/${encodeURIComponent(id)}`, {
      headers: currentEtag ? { 'If-None-Match': currentEtag } : undefined,
      timeout,
    })
    const nextEtag = response.headers.get('etag')
    if (response.status === 304) {
      if (nextEtag) set(id, nextEtag)
      return { status: 'not-modified', etag: nextEtag ?? currentEtag }
    }
    const memo = response._data
    if (!memo) throw new Error('메모 응답이 비어 있습니다')
    return { status: 'ok', memo, etag: nextEtag }
  }

  return { get, set, invalidate, onSaved, clear, fetchFull, fetchConditional }
}

export const memoEtags = createMemoEtagStore()

export function defaultMemoRawFetcher(): MemoRawFetcher {
  if (typeof $fetch !== 'undefined' && typeof $fetch.raw === 'function') {
    return (url, options) => $fetch.raw<Memo>(url, options)
  }
  return async (url, options) => ({
    status: 200,
    headers: { get: () => null },
    _data: await $fetch<Memo>(url, options),
  })
}

export interface CheckActiveMemoOptions {
  id: string
  version: string
  folder: string
  getEditRevision: () => number
  isStillValid: (requestedRevision: number) => boolean
  etags?: ReturnType<typeof createMemoEtagStore>
  rawFetch?: MemoRawFetcher
  timeout?: number
}

export type ActiveMemoCheckResult =
  | { kind: 'stale' }
  | { kind: 'not-modified' }
  | { kind: 'unchanged' }
  | { kind: 'changed'; memo: Memo }

/**
 * 열린 메모의 원격 변경 여부를 조건부 GET(If-None-Match / 304)과 editRevision 카운터로 확인한다.
 * - 304 응답이면 JSON 파싱·상태 갱신 없이 즉시 종료한다.
 * - 원격 변경이 감지됐지만 아직 화면에 반영되지 않은 상태에서는 로드된 버전의 ETag 를 덮어쓰지 않아
 *   이후 수동 새로고침에서도 200 으로 새 내용을 확실히 받아온다.
 */
export async function checkActiveMemoRefresh(options: CheckActiveMemoOptions): Promise<ActiveMemoCheckResult> {
  const etags = options.etags ?? memoEtags
  const rawFetch = options.rawFetch ?? defaultMemoRawFetcher()
  const requestedRevision = options.getEditRevision()
  const result = await etags.fetchConditional(options.id, rawFetch, options.timeout ?? 15_000)
  if (!options.isStillValid(requestedRevision)) return { kind: 'stale' }
  if (result.status === 'not-modified') return { kind: 'not-modified' }
  const changed = result.memo.version !== options.version || result.memo.folder !== options.folder
  if (!changed) {
    etags.set(options.id, result.etag)
    return { kind: 'unchanged' }
  }
  return { kind: 'changed', memo: result.memo }
}

interface RefreshOptions {
  scope: () => string | null
  online: () => boolean
  visible: () => boolean
  refreshTree: () => Promise<boolean>
  refreshActive: (manual: boolean) => Promise<boolean>
  setState: (state: MemoRefreshState) => void
  message: (error: unknown) => string
  now?: () => number
}

/** 화면 갱신을 공유하고 복귀 이벤트 중복과 이전 로그인 응답을 분리한다. */
export function createMemoRefresh(options: RefreshOptions) {
  const now = options.now ?? Date.now
  let pending: Promise<boolean> | null = null
  let pendingManual = false
  let revision = 0
  let refreshedAt: number | null = null

  function reset() {
    revision++
    pending = null
    refreshedAt = null
    options.setState({ status: 'idle', refreshedAt })
  }

  function refresh(manual = false): Promise<boolean> {
    const scope = options.scope()
    if (!scope) return Promise.resolve(false)
    if (!options.online()) {
      options.setState({ status: 'offline', refreshedAt })
      return Promise.resolve(false)
    }
    if (!manual && !options.visible()) return Promise.resolve(false)
    if (pending) return manual && !pendingManual ? pending.then(() => options.scope() === scope ? refresh(true) : false) : pending
    if (!manual && refreshedAt !== null && now() - refreshedAt < 30_000) return Promise.resolve(true)
    const requestedRevision = ++revision
    const current = () => revision === requestedRevision && options.scope() === scope
    pendingManual = manual
    options.setState({ status: 'refreshing', refreshedAt })
    const result = Promise.resolve().then(async () => {
      if (!current()) return false
      if (!(await options.refreshActive(manual))) {
        if (current()) options.setState({ status: 'error', refreshedAt, message: '현재 입력을 보존한 채 새로고침을 멈췄습니다. 저장 상태를 확인하세요.' })
        return false
      }
      if (!current()) return false
      const loaded = await options.refreshTree()
      if (!current()) return false
      if (!loaded) {
        options.setState({ status: 'error', refreshedAt, message: '목록을 새로고침하지 못했습니다. 다시 시도하세요.' })
        return false
      }
      refreshedAt = now()
      options.setState({ status: 'idle', refreshedAt })
      return true
    }).catch((error: unknown) => {
      if (current()) {
        options.setState(options.online() ? { status: 'error', refreshedAt, message: options.message(error) } : { status: 'offline', refreshedAt })
      }
      return false
    }).finally(() => { if (pending === result) pending = null })
    pending = result
    return result
  }

  return { refresh, reset }
}
