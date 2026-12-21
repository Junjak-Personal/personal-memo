import { ref, watch } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useTreeDragDrop } from './useTreeDragDrop'

class FakeElement {
  constructor(private rect: { top: number; height: number }) {}
  getBoundingClientRect() {
    return this.rect
  }
}

function dragEvent(clientY: number, element: FakeElement) {
  return {
    clientY,
    currentTarget: element,
    dataTransfer: { effectAllowed: '', dropEffect: '', setData: vi.fn() },
    preventDefault: vi.fn(),
  } as unknown as DragEvent
}

describe('useTreeDragDrop overRow 동일 slot 재할당 가드', () => {
  beforeEach(() => {
    vi.stubGlobal('ref', ref)
    vi.stubGlobal('HTMLElement', FakeElement)
    vi.stubGlobal('useStructureQueue', () => ({ push: vi.fn() }))
    vi.stubGlobal('parentOf', (path: string) => {
      const idx = path.lastIndexOf('/')
      return idx === -1 ? '' : path.slice(0, idx)
    })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('같은 key 와 place 의 연속 dragover 에서는 slot 참조를 재할당하지 않는다', () => {
    const dnd = useTreeDragDrop({
      onRelocated: vi.fn(),
      onReorder: vi.fn(),
      pinned: () => false,
    })
    const slotChanges = vi.fn()
    const stop = watch(dnd.slot, slotChanges, { flush: 'sync' })

    const rowEl = new FakeElement({ top: 100, height: 40 })
    dnd.start(dragEvent(100, rowEl), { kind: 'memo', id: 'm1', folder: '업무', label: '메모 1' })
    const target = { kind: 'memo' as const, id: 'm2', folder: '업무' }

    // 상단 절반(before)에서 여러 프레임 연속 dragover
    dnd.overRow(dragEvent(105, rowEl), target)
    const firstSlot = dnd.slot.value
    expect(firstSlot).toEqual({ key: 'm2', place: 'before' })
    expect(slotChanges).toHaveBeenCalledTimes(1)

    dnd.overRow(dragEvent(110, rowEl), target)
    dnd.overRow(dragEvent(115, rowEl), target)
    expect(dnd.slot.value).toBe(firstSlot)
    expect(slotChanges).toHaveBeenCalledTimes(1)

    // 하단 절반(after)으로 이동하면 1회만 갱신되고 이후 같은 영역에서는 재할당하지 않는다
    dnd.overRow(dragEvent(125, rowEl), target)
    const afterSlot = dnd.slot.value
    expect(afterSlot).toEqual({ key: 'm2', place: 'after' })
    expect(slotChanges).toHaveBeenCalledTimes(2)

    dnd.overRow(dragEvent(135, rowEl), target)
    expect(dnd.slot.value).toBe(afterSlot)
    expect(slotChanges).toHaveBeenCalledTimes(2)

    // 다른 행으로 이동하면 새 key 로 갱신된다
    dnd.overRow(dragEvent(135, rowEl), { kind: 'memo', id: 'm3', folder: '업무' })
    expect(dnd.slot.value).toEqual({ key: 'm3', place: 'after' })
    expect(slotChanges).toHaveBeenCalledTimes(3)

    stop()
  })

  it('폴더 가운데 영역 연속 dragover 에서는 over 를 중복 갱신하지 않고 slot 을 비운다', () => {
    const dnd = useTreeDragDrop({
      onRelocated: vi.fn(),
      onReorder: vi.fn(),
      pinned: () => false,
    })
    const overChanges = vi.fn()
    const stop = watch(dnd.over, overChanges, { flush: 'sync' })

    const rowEl = new FakeElement({ top: 100, height: 40 })
    dnd.start(dragEvent(100, rowEl), { kind: 'memo', id: 'm1', folder: '', label: '메모 1' })
    const folderTarget = { kind: 'folder' as const, path: '업무' }

    dnd.overRow(dragEvent(120, rowEl), folderTarget)
    dnd.overRow(dragEvent(122, rowEl), folderTarget)
    expect(dnd.slot.value).toBeNull()
    expect(dnd.over.value).toBe('업무')
    expect(overChanges).toHaveBeenCalledTimes(1)

    stop()
  })
})
