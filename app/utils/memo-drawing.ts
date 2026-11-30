import { Node } from '@tiptap/core'
import { z } from 'zod'

export const MIN_DRAWING_SIZE = 240
export const MAX_DRAWING_SIZE = 1600
export const DEFAULT_DRAWING_HEIGHT = 420
export const DRAWING_TYPE = 'memoDrawing'

const size = z.number().int().min(MIN_DRAWING_SIZE).max(MAX_DRAWING_SIZE)
export const drawingSize = z.strictObject({ height: size })
export type DrawingSize = z.infer<typeof drawingSize>

const drawingRecord = drawingSize.extend({
  version: z.literal(1),
  width: size.optional(),
  scene: z.string().min(1).nullable(),
})

export function parseDrawing(raw: string) {
  try {
    const result = drawingRecord.safeParse(JSON.parse(raw))
    return result.success ? result.data : null
  } catch {
    return null
  }
}

export type DrawingRecord = z.infer<typeof drawingRecord>

export function createDrawing({ height }: DrawingSize) {
  return { type: DRAWING_TYPE, attrs: { drawing: JSON.stringify({ version: 1, height, scene: null } satisfies DrawingRecord) } }
}

export function drawingAttribute(value: string) {
  return value.replaceAll('&', '&amp;').replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replaceAll('\r', '&#13;').replaceAll('\n', '&#10;')
}

export function drawingMarkdown(raw: string) {
  return `<div data-memo-drawing="${drawingAttribute(raw)}"></div>`
}

export function tokenizeMemoDrawing(source: string) {
  const match = /^ {0,3}<div\s+data-memo-drawing\s*=\s*(?:"[^"]*"|'[^']*')\s*><\/div>[\t ]*(?:\n|$)/i.exec(source)
  if (!match) return undefined
  // Tiptap's HTML parser decodes attributes through the registered node schema.
  return { type: 'html', raw: match[0], text: match[0], block: true }
}

export const MemoDrawing = Node.create({
  name: DRAWING_TYPE,
  group: 'block',
  atom: true,
  addAttributes() {
    return {
      drawing: {
        default: '',
        parseHTML: element => element.getAttribute('data-memo-drawing') ?? '',
        renderHTML: attrs => ({ 'data-memo-drawing': typeof attrs.drawing === 'string' ? attrs.drawing : '' }),
      },
    }
  },
  parseHTML() {
    return [{ tag: 'div[data-memo-drawing]' }]
  },
  renderHTML({ HTMLAttributes }) {
    return ['div', HTMLAttributes]
  },
  markdownTokenizer: {
    name: 'memoDrawingHtml',
    level: 'block',
    start: source => source.search(/<div\s+data-memo-drawing\s*=/i),
    tokenize: tokenizeMemoDrawing,
  },
  renderMarkdown(node) {
    // Keep invalid and future-version payloads so another edit cannot erase them.
    return drawingMarkdown(typeof node.attrs?.drawing === 'string' ? node.attrs.drawing : '')
  },
})
