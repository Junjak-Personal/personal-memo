import type { FolderOrder, MemoMeta } from '#shared/types/memo'
import { applyOrder, byCreatedDesc } from '#shared/utils/order'
import { compareDoneTodos, compareOpenTodos, TODO_FOLDER } from '#shared/utils/todo'

export interface VirtualAnchor {
  getBoundingClientRect: () => DOMRect
}

/** 폴더별로 메모를 1회 그룹핑해 트리 생성의 O(폴더×메모) 필터링을 O(폴더+메모)로 줄인다. */
export function groupMemosByFolder(memos: readonly MemoMeta[]): Map<string, MemoMeta[]> {
  const grouped = new Map<string, MemoMeta[]>()
  for (const memo of memos) {
    const bucket = grouped.get(memo.folder)
    if (bucket) bucket.push(memo)
    else grouped.set(memo.folder, [memo])
  }
  return grouped
}

/** 「할 일」 폴더 안의 끝낸 할 일은 트리에서 숨긴다 — 「완료 목록 보기」(/todo/done)에서 본다. */
export function isHiddenTodoMemo(memo: MemoMeta): boolean {
  return memo.folder === TODO_FOLDER && memo.done === true
}

/**
 * 한 폴더 안의 메모를 순서대로 정렬한다(숨긴 끝낸 할 일 포함).
 * 「할 일」 폴더는 날짜·중요도순이며, 그 외 폴더는 `.order.json` 과 생성일 역순을 따른다.
 */
export function sortFolderMemos(folderMemos: readonly MemoMeta[], folder: string, order: FolderOrder): MemoMeta[] {
  if (folder === TODO_FOLDER) {
    const open: MemoMeta[] = []
    const done: MemoMeta[] = []
    for (const memo of folderMemos) {
      if (memo.done === true) done.push(memo)
      else open.push(memo)
    }
    return [...open.sort(compareOpenTodos), ...done.sort(compareDoneTodos)]
  }
  return applyOrder(folderMemos, order.memos, (memo) => memo.id, byCreatedDesc)
}

/** 포인터 좌표(우클릭·길게 누르기)에 공유 드롭다운 메뉴를 띄우기 위한 가상 기준 요소. */
export function pointReference(x: number, y: number): VirtualAnchor {
  return {
    getBoundingClientRect: () => new DOMRect(x, y, 0, 0),
  }
}

export type RowMenuAnchor = VirtualAnchor & { isConnected?: boolean }

export interface RowMenuContentTarget {
  align: 'start' | 'end'
  source: 'context' | 'button'
  anchor: RowMenuAnchor
}

function isConnectedAnchor(anchor: RowMenuAnchor): boolean {
  return anchor.isConnected !== false
}

/**
 * 공유 UDropdownMenu 의 content prop 을 계산한다.
 * 닫힘 상태에서도 non-null `reference` 를 유지해야 Reka UI `useForwardProps` 가 `props.reference` 를
 * 반응형 의존성으로 계속 추적해, 버튼 클릭 시 메뉴가 화면 밖(-200%)으로 밀리지 않는다.
 */
export function resolveRowMenuContent(
  target: RowMenuContentTarget | null,
  lastAnchor: RowMenuAnchor,
  fallbackAnchor: VirtualAnchor,
) {
  const anchor = target?.anchor ?? (isConnectedAnchor(lastAnchor) ? lastAnchor : fallbackAnchor)
  return {
    align: target?.align ?? ('start' as const),
    side: 'bottom' as const,
    sideOffset: target?.source === 'context' ? 0 : 8,
    reference: anchor,
  }
}

/**
 * 모바일 터치 롱프레스 직후 손가락을 뗄 때 발생하는 합성 click 만 1회 차단한다.
 * 데스크톱 우클릭(`fromLongPress = false`)은 후속 click 이 없으므로 차단 상태를 남기지 않는다.
 */
export function createRowPressGuard() {
  let suppressedKey: string | null = null
  return {
    mark(key: string, fromLongPress: boolean) {
      suppressedKey = fromLongPress ? key : null
    },
    clear() {
      suppressedKey = null
    },
    consume(key: string): boolean {
      if (suppressedKey !== key) return false
      suppressedKey = null
      return true
    },
  }
}

const INTERACTIVE_TREE_CONTROL_SELECTOR = 'button, a, input, [role="checkbox"], [data-tree-no-drag]'

export interface ClosestCapableTarget {
  closest: (selector: string) => Element | object | null
}

/** 트리 행 내부 버튼·체크박스 등 인터랙티브 요소인지 판별한다(행 드래그 개시 차단용). */
export function isInteractiveTreeControl(target: EventTarget | ClosestCapableTarget | null): boolean {
  if (!target || typeof target !== 'object' || !('closest' in target) || typeof target.closest !== 'function') {
    return false
  }
  return target.closest(INTERACTIVE_TREE_CONTROL_SELECTOR) !== null
}

/** 메뉴가 열려 있을 때만 대상 행의 항목을 계산한다. 닫혀 있으면 계산 함수를 호출하지 않는다. */
export function resolveLazyMenuItems<TTarget, TItem>(
  target: TTarget | null,
  build: (target: TTarget) => TItem[][],
): TItem[][] {
  return target ? build(target) : []
}
