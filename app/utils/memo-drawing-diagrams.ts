import { convertToExcalidrawElements, FONT_FAMILY, getCommonBounds, ROUNDNESS } from '@excalidraw/excalidraw'
import type { ExcalidrawImperativeAPI } from '@excalidraw/excalidraw/types'

type Skeleton = NonNullable<Parameters<typeof convertToExcalidrawElements>[0]>[number]

const rounded = { type: ROUNDNESS.ADAPTIVE_RADIUS }
const blue = { strokeColor: '#1971c2', backgroundColor: '#d0ebff', fillStyle: 'solid' } as const
const green = { strokeColor: '#087f5b', backgroundColor: '#c3fae8', fillStyle: 'solid' } as const
const amber = { strokeColor: '#8f4b10', backgroundColor: '#ffec99', fillStyle: 'solid' } as const

function label(text: string, fontSize = 18) {
  return { text, fontSize, fontFamily: FONT_FAMILY.Helvetica, strokeColor: '#1e1e1e' }
}

const templates = {
  flowchart: [
    { id: 'start', type: 'rectangle', x: 0, y: 12, width: 68, height: 44, roundness: rounded, ...green, label: label('시작') },
    { id: 'process', type: 'rectangle', x: 94, y: 12, width: 74, height: 44, ...blue, label: label('처리') },
    { id: 'decision', type: 'diamond', x: 194, y: 0, width: 120, height: 68, ...amber, label: label('조건?') },
    { id: 'done', type: 'rectangle', x: 364, y: 12, width: 72, height: 44, roundness: rounded, ...green, label: label('완료') },
    { id: 'review', type: 'rectangle', x: 208, y: 122, width: 92, height: 44, ...blue, label: label('재검토') },
    { type: 'arrow', x: 73, y: 34, width: 16, start: { id: 'start' }, end: { id: 'process' } },
    { type: 'arrow', x: 173, y: 34, width: 16, start: { id: 'process' }, end: { id: 'decision' } },
    { type: 'arrow', x: 319, y: 34, width: 40, start: { id: 'decision' }, end: { id: 'done' }, label: label('예', 16) },
    { type: 'arrow', x: 253.5, y: 73, width: 1, height: 44, start: { id: 'decision' }, end: { id: 'review' } },
    { type: 'text', x: 270, y: 84, ...label('아니요', 16) },
  ],
  architecture: [
    { id: 'user', type: 'rectangle', x: 0, y: 10, width: 80, height: 52, roundness: rounded, ...green, label: label('사용자') },
    { id: 'web', type: 'rectangle', x: 112, y: 0, width: 88, height: 72, roundness: rounded, ...blue, label: label('웹 앱\nNuxt') },
    { id: 'api', type: 'rectangle', x: 232, y: 0, width: 88, height: 72, roundness: rounded, ...blue, label: label('API\n서버') },
    { id: 'db', type: 'ellipse', x: 352, y: 0, width: 72, height: 72, ...amber, label: label('DB', 20) },
    { type: 'arrow', x: 85, y: 36, width: 22, start: { id: 'user' }, end: { id: 'web' } },
    { type: 'arrow', x: 205, y: 36, width: 22, start: { id: 'web' }, end: { id: 'api' } },
    { type: 'arrow', x: 325, y: 36, width: 22, start: { id: 'api' }, end: { id: 'db' } },
  ],
  erd: [
    {
      id: 'user', type: 'rectangle', x: 0, y: 0, width: 156, height: 128, roundness: rounded, ...blue,
      label: label('User\n\nid (PK)\nname'),
    },
    {
      id: 'memo', type: 'rectangle', x: 248, y: 0, width: 156, height: 128, roundness: rounded, ...green,
      label: label('Memo\n\nid (PK)\nuser_id (FK)\ntitle'),
    },
    {
      type: 'arrow', x: 162, y: 64, width: 80, start: { id: 'user' }, end: { id: 'memo' },
      startArrowhead: 'crowfoot_one', endArrowhead: 'crowfoot_many', label: label('1 : N', 16),
    },
  ],
} satisfies Record<string, Skeleton[]>

export type MemoDrawingDiagram = keyof typeof templates

export function createDrawingDiagram(diagram: MemoDrawingDiagram, existing: ReturnType<ExcalidrawImperativeAPI['getSceneElements']>) {
  const elements = convertToExcalidrawElements(templates[diagram])
  if (!existing.length) return elements

  const [, top, right] = getCommonBounds(existing)
  const [minX, minY] = getCommonBounds(elements)
  const offsetX = right + 48 - minX
  const offsetY = top - minY
  return elements.map(element => ({ ...element, x: element.x + offsetX, y: element.y + offsetY }))
}
