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

/** 메뉴가 열려 있을 때만 대상 행의 항목을 계산한다. 닫혀 있으면 계산 함수를 호출하지 않는다. */
export function resolveLazyMenuItems<TTarget, TItem>(
  target: TTarget | null,
  build: (target: TTarget) => TItem[][],
): TItem[][] {
  return target ? build(target) : []
}
