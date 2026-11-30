import { createRequire } from 'node:module'
import { getSchema } from '@tiptap/core'
import { describe, expect, it } from 'vitest'
import { memoColumnsKit, memoColumnsSerializer } from './editor-columns'
import { createDrawing, drawingMarkdown, MemoDrawing, parseDrawing, tokenizeMemoDrawing } from './memo-drawing'

const require = createRequire(import.meta.resolve('@nuxt/ui'))
const { StarterKit } = require('@tiptap/starter-kit')
const { MarkdownManager } = require('@tiptap/markdown')
const extensions = [StarterKit, MemoDrawing, memoColumnsKit()]
const schema = getSchema(extensions)

describe('메모 그림 저장 형식', () => {
  it('새 그림은 높이만 저장하고 기존 너비와 장면은 그대로 읽는다', () => {
    const drawing = createDrawing({ height: 340 })
    expect(parseDrawing(drawing.attrs.drawing)).toEqual({ version: 1, height: 340, scene: null })

    const legacy = { version: 1, width: 520, height: 340, scene: '{ "elements": [] }' }
    const raw = JSON.stringify(legacy)
    expect(parseDrawing(raw)).toEqual(legacy)
    const manager = new MarkdownManager({ extensions })
    expect(manager.serialize({ type: 'doc', content: [{ type: 'memoDrawing', attrs: { drawing: raw } }] }))
      .toBe(drawingMarkdown(raw))

    for (const invalid of [
      '',
      JSON.stringify({ version: 2, height: 340, scene: null }),
      JSON.stringify({ version: 1, width: 520.5, height: 340, scene: null }),
      JSON.stringify({ version: 1, width: 0, height: 340, scene: null }),
      JSON.stringify({ version: 1, height: 100_000, scene: null }),
      JSON.stringify({ version: 1, height: 239, scene: null }),
      JSON.stringify({ version: 1, width: '520', height: 340, scene: null }),
      JSON.stringify({ version: 1, width: 520, height: 340, scene: [] }),
      JSON.stringify({ version: 1, width: 520, height: 340, scene: null, style: 'bad' }),
    ]) expect(parseDrawing(invalid)).toBeNull()
  })

  it('알 수 없는 원문을 HTML 속성으로 안전하게 왕복하고 뒤의 Markdown을 건드리지 않는다', () => {
    const raw = '" <script> &quot; & 한글\n끝'
    const html = '<div data-memo-drawing="&quot; &lt;script&gt; &amp;quot; &amp; 한글&#10;끝"></div>'
    const manager = new MarkdownManager({ extensions })
    expect(manager.serialize({ type: 'doc', content: [{ type: 'memoDrawing', attrs: { drawing: raw } }] })).toBe(html)
    expect(drawingMarkdown(raw)).toBe(html)
    expect(tokenizeMemoDrawing(`${html}\n\n## 다음 문단`)).toEqual({ type: 'html', raw: html + '\n', text: html + '\n', block: true })
    expect(tokenizeMemoDrawing('이전 문단 <div data-memo-drawing=""></div>')).toBeUndefined()
    expect(tokenizeMemoDrawing('`<div data-memo-drawing=""></div>`')).toBeUndefined()
  })

  it('다단 및 클립보드 HTML에 같은 장면 속성을 담는다', () => {
    const raw = JSON.stringify({ version: 1, width: 520, height: 340, scene: '{"elements":[]}' })
    const drawing = schema.node('memoDrawing', { drawing: raw })
    const spec = ['div', { 'data-memo-drawing': raw }]
    expect(memoColumnsSerializer(schema).nodes.memoDrawing!(drawing)).toEqual(spec)
    expect(schema.nodes.memoDrawing!.spec.toDOM!(drawing)).toEqual(spec)
  })
})
