import { describe, expect, it, vi } from 'vitest'
import type { MemoMeta } from '#shared/types/memo'
import { EMPTY_ORDER } from '#shared/utils/order'
import { TODO_FOLDER } from '#shared/utils/todo'
import { groupMemosByFolder, isHiddenTodoMemo, resolveLazyMenuItems, sortFolderMemos } from './sidebar-tree'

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
})
