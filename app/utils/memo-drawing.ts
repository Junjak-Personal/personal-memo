import { Node } from '@tiptap/core'
import { DRAWING_TYPE, drawingMarkdown } from '../../shared/utils/memo-drawing'

export {
  createDrawing, DEFAULT_DRAWING_HEIGHT, DRAWING_TYPE, drawingAttribute,
  drawingMarkdown, drawingSize, MAX_DRAWING_SIZE, MIN_DRAWING_SIZE, parseDrawing,
} from '../../shared/utils/memo-drawing'
export type { DrawingRecord, DrawingSize } from '../../shared/utils/memo-drawing'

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
