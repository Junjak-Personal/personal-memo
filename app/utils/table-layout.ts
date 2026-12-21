import type { Node, ResolvedPos } from '@tiptap/pm/model'
import { Plugin, PluginKey } from '@tiptap/pm/state'
import type { Transaction } from '@tiptap/pm/state'
import { TableMap } from '@tiptap/pm/tables'
import { Decoration, DecorationSet } from '@tiptap/pm/view'

/** DOM의 first/last 셀이 아니라 병합을 포함한 실제 표 격자에서 외곽을 구한다. */
export function tableCellLayouts(table: Node) {
  const map = TableMap.get(table)
  return [...new Set(map.map)].filter(offset => offset > 0).map(offset => {
    const rect = map.findCell(offset)
    const classes: string[] = []
    if (rect.left === 0) classes.push('memo-table-edge-s')
    if (rect.top === 0) classes.push('memo-table-edge-t')
    if (rect.left === 0 && rect.top === 0) classes.push('memo-table-corner-tl')
    if (rect.right === map.width && rect.top === 0) classes.push('memo-table-corner-tr')
    if (rect.left === 0 && rect.bottom === map.height) classes.push('memo-table-corner-bl')
    if (rect.right === map.width && rect.bottom === map.height) classes.push('memo-table-corner-br')
    return { offset, classes }
  })
}

function decorations(doc: Node): DecorationSet {
  const cells: Decoration[] = []
  doc.descendants((node, pos) => {
    if (node.type.spec.tableRole !== 'table') return
    for (const { offset, classes } of tableCellLayouts(node)) {
      const cell = node.nodeAt(offset)
      if (cell && classes.length) cells.push(Decoration.node(pos + 1 + offset, pos + 1 + offset + cell.nodeSize, { class: classes.join(' ') }))
    }
  })
  return cells.length ? DecorationSet.create(doc, cells) : DecorationSet.empty
}

function hasTableAncestor($pos: ResolvedPos): boolean {
  for (let depth = $pos.depth; depth > 0; depth--) {
    if ($pos.node(depth).type.spec.tableRole === 'table') return true
  }
  return false
}

function isInlineTextblockEdit(prevDoc: Node, oldStart: number, oldEnd: number, nextDoc: Node, newStart: number, newEnd: number): boolean {
  const $oldFrom = prevDoc.resolve(oldStart)
  if (!$oldFrom.parent.isTextblock) return false
  const $oldTo = oldStart === oldEnd ? $oldFrom : prevDoc.resolve(oldEnd)
  if (!$oldFrom.sameParent($oldTo)) return false
  const $newFrom = nextDoc.resolve(newStart)
  if (!$newFrom.parent.isTextblock) return false
  const $newTo = newStart === newEnd ? $newFrom : nextDoc.resolve(newEnd)
  return $newFrom.sameParent($newTo)
}

function rangeTouchesTable(doc: Node, from: number, to: number): boolean {
  const $from = doc.resolve(from)
  if (hasTableAncestor($from)) return true
  if (from === to) return false
  const $to = doc.resolve(to)
  if (hasTableAncestor($to)) return true
  let found = false
  doc.nodesBetween(from, to, (node) => {
    if (found) return false
    if (node.type.spec.tableRole === 'table') {
      found = true
      return false
    }
    return !node.isTextblock
  })
  return found
}

/**
 * 변경된 step 범위가 표 구조(표 삽입·삭제·행/열/병합·셀 속성)와 관련 있는지 판정한다.
 * 표 바깥 편집이나 셀 내부의 순수 텍스트 입력이면 전체 doc.descendants() 재스캔 없이 기존 decoration 매핑만 재사용한다.
 */
export function transactionTouchesTable(tr: Transaction): boolean {
  for (let i = 0; i < tr.steps.length; i++) {
    const step = tr.steps[i]!
    const map = tr.mapping.maps[i]!
    const prevDoc = tr.docs[i]!
    const nextDoc = tr.docs[i + 1] ?? tr.doc
    let hadRange = false
    let touched = false
    map.forEach((oldStart, oldEnd, newStart, newEnd) => {
      hadRange = true
      if (touched) return
      if (isInlineTextblockEdit(prevDoc, oldStart, oldEnd, nextDoc, newStart, newEnd)) return
      if (rangeTouchesTable(prevDoc, oldStart, oldEnd) || rangeTouchesTable(nextDoc, newStart, newEnd)) {
        touched = true
      }
    })
    if (touched) return true
    if (!hadRange && 'pos' in step && typeof step.pos === 'number') {
      const prevNode = prevDoc.nodeAt(step.pos)
      const nextNode = nextDoc.nodeAt(step.pos)
      if (prevNode?.type.spec.tableRole || nextNode?.type.spec.tableRole) return true
    }
  }
  return false
}

/** 표시 전용 decoration이다. HTML/Markdown 저장 내용이나 undo 기록은 바꾸지 않는다. */
export function tableLayoutPlugin() {
  const key = new PluginKey<DecorationSet>('memo-table-layout')
  return new Plugin<DecorationSet>({
    key,
    state: {
      init: (_config, state) => decorations(state.doc),
      apply: (tr, previous) => {
        if (!tr.docChanged) return previous
        if (transactionTouchesTable(tr)) return decorations(tr.doc)
        return previous === DecorationSet.empty ? DecorationSet.empty : previous.map(tr.mapping, tr.doc)
      },
    },
    props: { decorations: state => key.getState(state) },
  })
}
