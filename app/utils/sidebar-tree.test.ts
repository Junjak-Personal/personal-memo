import { describe, expect, it, vi } from 'vitest'
import type { MemoMeta } from '#shared/types/memo'
import { EMPTY_ORDER } from '#shared/utils/order'
import { TODO_FOLDER } from '#shared/utils/todo'
import {
  createRowPressGuard,
  groupMemosByFolder,
  isHiddenTodoMemo,
  isInteractiveTreeControl,
  pointReference,
  resolveLazyMenuItems,
  resolveRowMenuContent,
  sortFolderMemos,
  type RowMenuAnchor,
  type VirtualAnchor,
} from './sidebar-tree'

function memo(patch: Partial<MemoMeta> & { id: string }): MemoMeta {
  return {
    path: `${patch.folder ? `${patch.folder}/` : ''}${patch.id}.md`,
    folder: '',
    title: patch.id,
    created: '2026-01-01T00:00:00.000Z',
    updated: '2026-01-01T00:00:00.000Z',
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

describe('sidebar-tree 그룹핑·정렬·지연 메뉴', () => {
  it('groupMemosByFolder 는 메모를 1회 순회로 폴더별 Map 에 묶는다', () => {
    const grouped = groupMemosByFolder([
      memo({ id: 'root-1', folder: '' }),
      memo({ id: 'work-1', folder: '업무' }),
      memo({ id: 'work-2', folder: '업무' }),
      memo({ id: 'sub-1', folder: '업무/회의' }),
    ])
    expect(grouped.get('')?.map(m => m.id)).toEqual(['root-1'])
    expect(grouped.get('업무')?.map(m => m.id)).toEqual(['work-1', 'work-2'])
    expect(grouped.get('업무/회의')?.map(m => m.id)).toEqual(['sub-1'])
    expect(grouped.get('없는폴더')).toBeUndefined()
  })

  it('sortFolderMemos 는 일반 폴더의 저장 순서와 할 일 폴더의 미완료·완료 규칙을 지킨다', () => {
    const work = [
      memo({ id: 'a', folder: '업무', created: '2026-01-01T00:00:00.000Z' }),
      memo({ id: 'b', folder: '업무', created: '2026-01-02T00:00:00.000Z' }),
      memo({ id: 'c', folder: '업무', created: '2026-01-03T00:00:00.000Z' }),
    ]
    expect(sortFolderMemos(work, '업무', { folders: [], memos: ['a', 'b'] }).map(m => m.id)).toEqual(['c', 'a', 'b'])

    const todos = [
      memo({ id: 'done-1', folder: TODO_FOLDER, done: true }),
      memo({ id: 'open-low', folder: TODO_FOLDER, done: false, priority: 'low' }),
      memo({ id: 'open-high', folder: TODO_FOLDER, done: false, priority: 'high' }),
    ]
    const sortedTodos = sortFolderMemos(todos, TODO_FOLDER, EMPTY_ORDER)
    expect(sortedTodos.map(m => m.id)).toEqual(['open-high', 'open-low', 'done-1'])
    expect(sortedTodos.filter(m => !isHiddenTodoMemo(m)).map(m => m.id)).toEqual(['open-high', 'open-low'])
  })

  it('resolveLazyMenuItems 는 메뉴가 닫혀 있을 때 항목 빌더를 호출하지 않고 열릴 때만 대상 1건을 계산한다', () => {
    const build = vi.fn((key: string) => [[{ label: key }]])
    expect(resolveLazyMenuItems(null, build)).toEqual([])
    expect(build).not.toHaveBeenCalled()

    expect(resolveLazyMenuItems('memo-1', build)).toEqual([[{ label: 'memo-1' }]])
    expect(build).toHaveBeenCalledTimes(1)
    expect(build).toHaveBeenCalledWith('memo-1')
  })

  it('resolveRowMenuContent 는 닫힘·열림 모든 상태에서 non-null reference 를 유지한다', () => {
    const fallback = pointReference(0, 0)
    const connectedButton: RowMenuAnchor = {
      isConnected: true,
      getBoundingClientRect: () => new DOMRect(197, 230, 24, 24),
    }
    const detachedButton: RowMenuAnchor = {
      isConnected: false,
      getBoundingClientRect: () => new DOMRect(0, 0, 0, 0),
    }
    const contextAnchor: VirtualAnchor = pointReference(80, 240)

    // 초기 닫힘 상태에서도 reference 키가 non-null 이어야 Reka UI useForwardProps 가 추적한다.
    const initialClosed = resolveRowMenuContent(null, fallback, fallback)
    expect(initialClosed).toEqual({
      align: 'start',
      side: 'bottom',
      sideOffset: 8,
      reference: fallback,
    })

    // 트리 ⋯ 버튼으로 열릴 때 해당 버튼 앵커를 전달한다.
    const openedByButton = resolveRowMenuContent(
      { align: 'start', source: 'button', anchor: connectedButton },
      connectedButton,
      fallback,
    )
    expect(openedByButton).toEqual({
      align: 'start',
      side: 'bottom',
      sideOffset: 8,
      reference: connectedButton,
    })

    // 우클릭 컨텍스트 메뉴는 sideOffset 0 으로 가상 앵커를 전달한다.
    const openedByContext = resolveRowMenuContent(
      { align: 'start', source: 'context', anchor: contextAnchor },
      contextAnchor,
      fallback,
    )
    expect(openedByContext).toEqual({
      align: 'start',
      side: 'bottom',
      sideOffset: 0,
      reference: contextAnchor,
    })

    // 닫힘 전환 중에는 연결된 직전 앵커를 유지하고, 분리된 DOM 앵커는 fallback 으로 되돌린다.
    expect(resolveRowMenuContent(null, connectedButton, fallback).reference).toBe(connectedButton)
    expect(resolveRowMenuContent(null, detachedButton, fallback).reference).toBe(fallback)
  })

  it('createRowPressGuard 는 터치 롱프레스 직후 1회 클릭만 차단하고 데스크톱 우클릭에는 차단 상태를 남기지 않는다', () => {
    const guard = createRowPressGuard()

    // 데스크톱 우클릭(fromLongPress=false)은 다음 클릭을 삼키지 않는다.
    guard.mark('folder:2026년', false)
    expect(guard.consume('folder:2026년')).toBe(false)

    // 터치 롱프레스(fromLongPress=true)는 같은 행의 합성 click 만 1회 차단한다.
    guard.mark('folder:2026년', true)
    expect(guard.consume('folder:다른폴더')).toBe(false)
    expect(guard.consume('folder:2026년')).toBe(true)
    expect(guard.consume('folder:2026년')).toBe(false)

    // 메뉴 닫기(clear) 또는 데스크톱 우클릭은 이전 롱프레스 차단 상태를 초기화한다.
    guard.mark('folder:2026년', true)
    guard.clear()
    expect(guard.consume('folder:2026년')).toBe(false)

    guard.mark('folder:2026년', true)
    guard.mark('folder:2026년', false)
    expect(guard.consume('folder:2026년')).toBe(false)
  })

  it('isInteractiveTreeControl 은 행 내부 버튼·체크박스 등 인터랙티브 요소만 판별한다', () => {
    const buttonTarget = { closest: vi.fn(() => ({})) }
    const labelTarget = { closest: vi.fn(() => null) }

    expect(isInteractiveTreeControl(buttonTarget)).toBe(true)
    expect(isInteractiveTreeControl(labelTarget)).toBe(false)
    expect(isInteractiveTreeControl(null)).toBe(false)
  })
})
