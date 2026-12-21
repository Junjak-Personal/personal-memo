import { Schema } from '@tiptap/pm/model'
import type { Node } from '@tiptap/pm/model'
import { EditorState, TextSelection } from '@tiptap/pm/state'
import { tableNodes } from '@tiptap/pm/tables'
import { DecorationSet } from '@tiptap/pm/view'
import { describe, expect, it, vi } from 'vitest'
import { tableCellLayouts, tableLayoutPlugin, transactionTouchesTable } from './table-layout'

const schema = new Schema({ nodes: {
  doc: { content: 'block+' }, paragraph: { group: 'block', content: 'text*' }, text: {},
  ...tableNodes({ tableGroup: 'block', cellContent: 'paragraph+', cellAttributes: {} }),
} })
const p = (text: string) => schema.node('paragraph', null, text ? schema.text(text) : undefined)
const c = (text: string, attrs = {}) => schema.node('table_cell', attrs, p(text))
const h = (text: string, attrs = {}) => schema.node('table_header', attrs, p(text))
const row = (...cells: Node[]) => schema.node('table_row', null, cells)
const table = (...rows: Node[]) => schema.node('table', null, rows)
const classes = (value: Node) => Object.fromEntries(tableCellLayouts(value).map(cell => [value.nodeAt(cell.offset)!.textContent, cell.classes]))
const example = () => table(row(h('유형'), h('오늘 요약')), row(c('개발', { rowspan: 2 }), c('구현')), row(c('검증')))

describe('표의 실제 격자 외곽·모서리', () => {
  it('개발의 좌하단은 외곽, 검증의 좌하단은 내부로 처리해 중복 왼쪽 선을 없앤다', () => {
    const found = classes(example())
    expect(found['개발']).toEqual(['memo-table-edge-s', 'memo-table-corner-bl'])
    expect(found['검증']).toEqual(['memo-table-corner-br'])
    expect(found['구현']).toEqual([])
    expect(found['유형']).toContain('memo-table-corner-tl')
    expect(found['오늘 요약']).toContain('memo-table-corner-tr')
  })
  it('colspan으로 상단 전체를 차지한 셀에는 양쪽 위 모서리를 부여한다', () => {
    const found = classes(table(row(h('오늘 요약', { colspan: 2 })), row(c('개발'), c('검증'))))
    expect(found['오늘 요약']).toEqual(['memo-table-edge-s', 'memo-table-edge-t', 'memo-table-corner-tl', 'memo-table-corner-tr'])
    expect(found['개발']).toEqual(['memo-table-edge-s', 'memo-table-corner-bl'])
    expect(found['검증']).toEqual(['memo-table-corner-br'])
  })
  it('행·열을 동시에 병합한 셀과 아래 행의 내부 셀을 구분한다', () => {
    const found = classes(table(row(h('유형'), h('작업'), h('상태')), row(c('개발', { rowspan: 2, colspan: 2 }), c('구현')), row(c('검증'))))
    expect(found['개발']).toEqual(['memo-table-edge-s', 'memo-table-corner-bl'])
    expect(found['검증']).toEqual(['memo-table-corner-br'])
  })
  it('일반 표의 외곽은 기존과 같고 중간 행/헤더에 위쪽 선을 중복하지 않는다', () => {
    const found = classes(table(row(h('A'), h('B')), row(h('C'), c('D')), row(c('E'), c('F'))))
    expect(found.A).toEqual(['memo-table-edge-s', 'memo-table-edge-t', 'memo-table-corner-tl'])
    expect(found.B).toEqual(['memo-table-edge-t', 'memo-table-corner-tr'])
    expect(found.C).toEqual(['memo-table-edge-s'])
    expect(found.D).toEqual([])
    expect(found.E).toEqual(['memo-table-edge-s', 'memo-table-corner-bl'])
    expect(found.F).toEqual(['memo-table-corner-br'])
  })
  it('셀 하나인 표는 네 모서리를 모두 가진다', () => {
    expect(classes(table(row(c('하나'))))['하나']).toEqual(['memo-table-edge-s', 'memo-table-edge-t', 'memo-table-corner-tl', 'memo-table-corner-tr', 'memo-table-corner-bl', 'memo-table-corner-br'])
  })
  it('decorations는 문서 위치/내용 변경 때 재계산되고 저장 내용과 selection만 바뀔 때는 건드리지 않는다', () => {
    const plugin = tableLayoutPlugin()
    let state = EditorState.create({ doc: schema.node('doc', null, [p('앞'), example()]), plugins: [plugin] })
    const original = state.doc.toJSON()
    const before = plugin.getState(state)!
    const firstCell = before.find()[0]!
    expect(state.doc.nodeAt(firstCell.from)?.textContent).toBe('유형')
    expect(state.doc.toJSON()).toEqual(original)
    state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, 1)))
    expect(plugin.getState(state)).toBe(before)
    const inserted = p('새 문단')
    state = state.apply(state.tr.insert(0, inserted))
    const after = plugin.getState(state)!
    expect(after.find()[0]!.from).toBe(firstCell.from + inserted.nodeSize)
    expect(state.doc.nodeAt(after.find()[0]!.from)?.textContent).toBe('유형')
    expect(JSON.stringify(state.doc.toJSON())).not.toContain('memo-table-corner')
  })

  it('표가 없거나 표와 무관한 편집·셀 내부 텍스트 입력은 doc.descendants 재스캔 없이 매핑을 재사용한다', () => {
    const plugin = tableLayoutPlugin()
    // 1. 표가 없는 문서에서 입력 시 doc.descendants 호출 없이 DecorationSet.empty 유지
    let noTable = EditorState.create({ doc: schema.node('doc', null, [p('일반 문단')]), plugins: [plugin] })
    expect(plugin.getState(noTable)).toBe(DecorationSet.empty)
    const noTableTr = noTable.tr.insertText(' 추가', 3)
    const noTableSpy = vi.spyOn(noTableTr.doc, 'descendants')
    expect(transactionTouchesTable(noTableTr)).toBe(false)
    noTable = noTable.apply(noTableTr)
    expect(noTableSpy).not.toHaveBeenCalled()
    expect(plugin.getState(noTable)).toBe(DecorationSet.empty)

    // 2. 표가 있는 문서에서 표 바깥 문단 편집 시 doc.descendants 재스캔 없이 위치만 매핑
    let withTable = EditorState.create({ doc: schema.node('doc', null, [p('앞'), example(), p('뒤')]), plugins: [plugin] })
    const beforeFirst = plugin.getState(withTable)!.find()[0]!
    const outsideTr = withTable.tr.insert(0, p('새 앞 문단'))
    const outsideSpy = vi.spyOn(outsideTr.doc, 'descendants')
    expect(transactionTouchesTable(outsideTr)).toBe(false)
    withTable = withTable.apply(outsideTr)
    expect(outsideSpy).not.toHaveBeenCalled()
    expect(plugin.getState(withTable)!.find()[0]!.from).toBe(beforeFirst.from + p('새 앞 문단').nodeSize)

    // 3. 셀 내부 텍스트 입력도 표 구조와 무관하므로 재스캔 없이 매핑 유지
    const cellFrom = plugin.getState(withTable)!.find()[0]!.from
    const inlineTr = withTable.tr.insertText('!', cellFrom + 2)
    const inlineSpy = vi.spyOn(inlineTr.doc, 'descendants')
    expect(transactionTouchesTable(inlineTr)).toBe(false)
    withTable = withTable.apply(inlineTr)
    expect(inlineSpy).not.toHaveBeenCalled()
    expect(withTable.doc.nodeAt(plugin.getState(withTable)!.find()[0]!.from)?.textContent).toBe('!유형')

    // 4. 표 삽입·셀 colspan/rowspan 변경·표 삭제는 재계산한다
    const insertTableTr = noTable.tr.insert(noTable.doc.content.size, example())
    expect(transactionTouchesTable(insertTableTr)).toBe(true)
    noTable = noTable.apply(insertTableTr)
    expect(plugin.getState(noTable)!.find().length).toBeGreaterThan(0)

    const cellPos = plugin.getState(noTable)!.find()[0]!.from
    const attrTr = noTable.tr.setNodeAttribute(cellPos, 'colspan', 2)
    expect(transactionTouchesTable(attrTr)).toBe(true)

    const tableStart = p('일반 문단 추가').nodeSize
    const deleteTableTr = noTable.tr.delete(tableStart, noTable.doc.content.size)
    expect(transactionTouchesTable(deleteTableTr)).toBe(true)
    noTable = noTable.apply(deleteTableTr)
    expect(plugin.getState(noTable)).toBe(DecorationSet.empty)
  })
})
