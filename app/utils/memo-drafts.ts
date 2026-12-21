/**
 * 저장하지 못한 수정을 이 기기에 보관한다 (설계문서 §7.2 — 오프라인 보호, 2026-10-07).
 *
 * 저장 요청을 보내기 «전에» 적고, 서버가 받으면 지운다. 그래서 연결이 끊기거나 앱이 꺼져도 마지막으로 보내려던
 * 내용이 남는다. 다시 연결되면 보관함이 대신 저장하고(plugins/memo-drafts.client.ts), 그 메모를 열면 화면이 되살린다.
 *
 * localStorage 는 막혀 있을 수 있다(사생활 보호 창 등) — 읽기·쓰기는 전부 실패해도 조용히 넘어가고 false 를 돌려준다.
 * 이 보관은 «덤»이다. 저장의 원본은 언제나 서버다.
 */
import type { MemoInput } from '#shared/types/memo'
import { apiStatus } from './api-error'

const PREFIX = 'memo-draft:'

export interface MemoDraft {
  id: string
  /** 이 수정이 기준으로 삼은 서버 버전. 서버가 그 뒤에 바뀌었으면 자동으로 덮지 않는다 */
  baseVersion: string
  input: Required<MemoInput>
  /** 보관한 시각 (ISO) */
  savedAt: string
  /** 서버가 409 로 거절했다 — 사람이 고를 때까지 자동 저장하지 않는다 */
  conflict?: boolean
  /** 원문 편집에서 보관했다. 자동 재전송·시각 편집기 정규화 대신 원문 편집에서 복구한다. */
  source?: boolean
  /** 자동 재전송 전에 최초 형식 검사를 하거나 명시적 형식 변경 승인을 받아야 한다. */
  review?: 'pending' | 'format'
}

function storage(): Storage | null {
  try {
    return globalThis.localStorage ?? null
  } catch {
    return null
  }
}

function isDraft(value: unknown): value is MemoDraft {
  if (typeof value !== 'object' || value === null) return false
  const d = value as Record<string, unknown>
  const input = d.input as Record<string, unknown> | undefined
  return (
    typeof d.id === 'string' &&
    typeof d.baseVersion === 'string' &&
    typeof d.savedAt === 'string' &&
    typeof input === 'object' &&
    input !== null &&
    typeof input.title === 'string' &&
    typeof input.content === 'string' &&
    Array.isArray(input.tags)
  )
}

export function readDraft(id: string, store = storage()): MemoDraft | null {
  try {
    const raw = store?.getItem(PREFIX + id)
    if (!raw) return null
    const parsed: unknown = JSON.parse(raw)
    return isDraft(parsed) ? parsed : null
  } catch {
    return null
  }
}

export function writeDraft(draft: MemoDraft, store = storage()) {
  try {
    if (!store) return false
    store.setItem(PREFIX + draft.id, JSON.stringify(draft))
    return true
  } catch {
    return false
  }
}

export function removeDraft(id: string, store = storage()) {
  try {
    store?.removeItem(PREFIX + id)
  } catch {
    // 지우지 못하면 다음 저장이 덮어쓴다
  }
}

export const MEMO_DRAFTS_EVENT = 'memo-drafts-changed'

export type MemoDraftMeta = Pick<MemoDraft, 'id' | 'source' | 'review' | 'conflict'> & Pick<MemoDraft['input'], 'title'>

export type MemoDraftChangeDetail =
  | { kind: 'upsert'; draft: MemoDraftMeta }
  | { kind: 'remove'; id: string }
  | { kind: 'sync' }

export function toDraftMeta(draft: MemoDraft): MemoDraftMeta {
  return {
    id: draft.id,
    title: draft.input.title,
    source: draft.source,
    review: draft.review,
    conflict: draft.conflict,
  }
}

export function dispatchDraftChange(detail: MemoDraftChangeDetail) {
  if (typeof window === 'undefined') return
  if (typeof CustomEvent === 'function') {
    window.dispatchEvent(new CustomEvent<MemoDraftChangeDetail>(MEMO_DRAFTS_EVENT, { detail }))
  } else {
    window.dispatchEvent(new Event(MEMO_DRAFTS_EVENT))
  }
}

export function notifyDraftUpserted(draft: MemoDraft) {
  dispatchDraftChange({ kind: 'upsert', draft: toDraftMeta(draft) })
}

export function notifyDraftRemoved(id: string) {
  dispatchDraftChange({ kind: 'remove', id })
}

export function isDraftChangeDetail(value: unknown): value is MemoDraftChangeDetail {
  if (typeof value !== 'object' || value === null) return false
  const detail = value as Record<string, unknown>
  if (detail.kind === 'sync') return true
  if (detail.kind === 'remove') return typeof detail.id === 'string'
  if (detail.kind === 'upsert') {
    const draft = detail.draft as Record<string, unknown> | undefined
    return typeof draft === 'object' && draft !== null && typeof draft.id === 'string' && typeof draft.title === 'string'
  }
  return false
}

export interface DraftMetaSnapshot {
  pendingDrafts: number
  conflicts: number
  pendingItems: MemoDraftMeta[]
}

/**
 * 초안 변경 이벤트마다 localStorage 전체를 순회·파싱하지 않도록 메모리 맵으로 단일 항목을 증분 갱신한다.
 * 최초 로드나 다른 탭의 storage 이벤트처럼 전체 정합성이 필요한 시점에만 listDrafts() 로 재동기화한다.
 */
export function createDraftMetaStore(readAll: () => MemoDraft[] = listDrafts) {
  const entries = new Map<string, MemoDraftMeta>()
  let hydrated = false

  function snapshot(): DraftMetaSnapshot {
    const pendingItems = [...entries.values()]
    let conflicts = 0
    for (const item of pendingItems) {
      if (item.conflict) conflicts++
    }
    return {
      pendingDrafts: pendingItems.length,
      conflicts,
      pendingItems,
    }
  }

  function sync(): DraftMetaSnapshot {
    entries.clear()
    for (const draft of readAll()) {
      entries.set(draft.id, toDraftMeta(draft))
    }
    hydrated = true
    return snapshot()
  }

  function apply(detail: MemoDraftChangeDetail): DraftMetaSnapshot {
    if (detail.kind === 'sync' || !hydrated) return sync()
    if (detail.kind === 'upsert') {
      entries.set(detail.draft.id, detail.draft)
      return snapshot()
    }
    entries.delete(detail.id)
    return snapshot()
  }

  return {
    sync,
    apply,
    isHydrated: () => hydrated,
  }
}

/** 늦은 저장 응답이 다른 탭이나 더 최근 입력의 보관 수정을 지우지 못하게 한다. */
export function removeSavedDraft(saved: MemoDraft, store = storage()): boolean {
  const current = readDraft(saved.id, store)
  if (!current || JSON.stringify(current) !== JSON.stringify(saved)) return false
  removeDraft(saved.id, store)
  return true
}

export function markDraftConflict(requested: MemoDraft, store = storage()): MemoDraft | null {
  const current = readDraft(requested.id, store)
  if (!current || JSON.stringify(current) !== JSON.stringify(requested)) return null
  const updated: MemoDraft = { ...current, conflict: true }
  return writeDraft(updated, store) ? updated : null
}

/** 내용은 보내지 않고 다른 탭에 재조회 계기만 알린다. */
export function notifyMemoSaved(store = storage()) {
  try { store?.setItem('memo-saved-at', String(Date.now())) } catch { /* 저장 자체는 이미 성공했다 */ }
}

export function listDrafts(store = storage()): MemoDraft[] {
  if (!store) return []
  const out: MemoDraft[] = []
  try {
    for (let i = 0; i < store.length; i++) {
      const key = store.key(i)
      if (!key?.startsWith(PREFIX)) continue
      const draft = readDraft(key.slice(PREFIX.length), store)
      if (draft) out.push(draft)
    }
  } catch {
    return out
  }
  return out
}

/** 응답이 없었다 — 서버가 거절한 게 아니라 닿지 못했다 */
export function isNetworkError(error: unknown) {
  return apiStatus(error) === null || (typeof navigator !== 'undefined' && navigator.onLine === false)
}
