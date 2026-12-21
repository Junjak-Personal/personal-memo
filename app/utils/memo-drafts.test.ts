import { describe, expect, it, vi } from 'vitest'
import { createDraftMetaStore, listDrafts, markDraftConflict, type MemoDraft, readDraft, removeDraft, removeSavedDraft, toDraftMeta, writeDraft } from './memo-drafts'

/** localStorage 흉내 */
class MemoryStorage implements Storage {
  private map = new Map<string, string>()
  get length() {
    return this.map.size
  }
  clear() {
    this.map.clear()
  }
  getItem(key: string) {
    return this.map.get(key) ?? null
  }
  key(index: number) {
    return [...this.map.keys()][index] ?? null
  }
  removeItem(key: string) {
    this.map.delete(key)
  }
  setItem(key: string, value: string) {
    this.map.set(key, value)
  }
}

function draft(id: string): MemoDraft {
  return {
    id,
    baseVersion: 'v1',
    input: { title: '제목', content: '본문', date: null, dateEnd: null, tags: ['업무'] },
    savedAt: '2026-10-07T02:00:00.000Z',
  }
}

describe('memo-drafts', () => {
  it('지연된 성공·409 응답이 더 최신의 원문 초안을 지우거나 덮지 않는다', () => {
    const store = new MemoryStorage()
    const requested = draft('A')
    writeDraft(requested, store)
    const latest = { ...requested, source: true, input: { ...requested.input, content: '최신 원문' }, savedAt: '2026-11-17T00:00:00Z' }
    writeDraft(latest, store)
    removeSavedDraft(requested, store)
    markDraftConflict(requested, store)
    expect(readDraft('A', store)).toEqual(latest)
    markDraftConflict(latest, store)
    expect(readDraft('A', store)).toEqual({ ...latest, conflict: true })
  })
  it('쓰고 읽고 지운다', () => {
    const store = new MemoryStorage()
    expect(writeDraft(draft('A'), store)).toBe(true)
    expect(readDraft('A', store)).toEqual(draft('A'))
    removeDraft('A', store)
    expect(readDraft('A', store)).toBeNull()
  })

  it('목록은 보관함 키만, 모양이 틀린 것은 뺀다', () => {
    const store = new MemoryStorage()
    writeDraft(draft('A'), store)
    writeDraft(draft('p:업무/회의.md'), store)
    store.setItem('memo-draft:broken', '{"id":"broken"}')
    store.setItem('memo-draft:notjson', '{')
    store.setItem('other', 'x')
    expect(listDrafts(store).map((d) => d.id).sort()).toEqual(['A', 'p:업무/회의.md'])
  })

  it('저장소를 못 쓰면 조용히 false', () => {
    const broken = new MemoryStorage()
    broken.setItem = () => {
      throw new Error('QuotaExceededError')
    }
    expect(writeDraft(draft('A'), broken)).toBe(false)
    expect(writeDraft(draft('A'), null)).toBe(false)
    expect(listDrafts(null)).toEqual([])
  })

  it('createDraftMetaStore 는 동일 탭 upsert/remove 에서 localStorage 전체 순회 없이 단일 항목만 증분 갱신한다', () => {
    const store = new MemoryStorage()
    writeDraft(draft('A'), store)
    const readAll = vi.fn(() => listDrafts(store))
    const metaStore = createDraftMetaStore(readAll)

    const initial = metaStore.sync()
    expect(readAll).toHaveBeenCalledTimes(1)
    expect(initial.pendingDrafts).toBe(1)
    expect(initial.conflicts).toBe(0)

    const updatedB = metaStore.apply({
      kind: 'upsert',
      draft: toDraftMeta({ ...draft('B'), conflict: true }),
    })
    expect(readAll).toHaveBeenCalledTimes(1)
    expect(updatedB.pendingDrafts).toBe(2)
    expect(updatedB.conflicts).toBe(1)

    const afterRemove = metaStore.apply({ kind: 'remove', id: 'A' })
    expect(readAll).toHaveBeenCalledTimes(1)
    expect(afterRemove.pendingDrafts).toBe(1)
    expect(afterRemove.pendingItems.map(item => item.id)).toEqual(['B'])

    // cross-tab storage 이벤트 시에는 sync 로 전체 재동기화한다
    writeDraft(draft('C'), store)
    const resynced = metaStore.apply({ kind: 'sync' })
    expect(readAll).toHaveBeenCalledTimes(2)
    expect(resynced.pendingItems.map(item => item.id).sort()).toEqual(['A', 'C'])
  })
})
