import type {
  BoundElement, ExcalidrawArrowElement, ExcalidrawElement, ExcalidrawFlowchartNodeElement,
  ExcalidrawTextElement, PointBinding,
} from '@excalidraw/excalidraw/element/types'
import { z } from 'zod'
import {
  createDrawing, DEFAULT_DRAWING_HEIGHT, drawingMarkdown, drawingSize, MCP_DIAGRAM_MARKER,
} from '../../shared/utils/memo-drawing'
import { ulid } from '../../shared/utils/ulid'
import { MemoError } from '../memo/errors'

const nodeId = z.string().trim().min(1).max(64)
const GRID_SIZE = 16
const gridCoordinate = z.number().int().min(0).max(GRID_SIZE - 1)
const diagram = z.object({
  height: drawingSize.shape.height.default(DEFAULT_DRAWING_HEIGHT).describe('그림판 높이(px). 생략하면 420. 폭은 메모에 맞춘다.'),
  nodes: z.array(z.strictObject({
    id: nodeId,
    label: z.string().trim().min(1).max(120),
    column: gridCoordinate.describe('왼쪽부터 0인 열 번호'),
    row: gridCoordinate.describe('위부터 0인 행 번호'),
    shape: z.enum(['rectangle', 'diamond', 'ellipse']).default('rectangle'),
  })).min(1).max(48).describe('도형. 각 id 및 (column, row) 조합은 고유해야 한다.'),
  edges: z.array(z.strictObject({
    from: nodeId,
    to: nodeId,
    label: z.string().trim().max(80).optional(),
  })).max(96).default([]).describe('from 도형에서 to 도형으로 향하는 화살표. label은 선택.'),
})

export const diagramInput = diagram.shape

type Diagram = z.infer<typeof diagram>
type Shape = ExcalidrawFlowchartNodeElement['type']
type Point = [number, number]
type Bounds = Pick<ExcalidrawElement, 'x' | 'y' | 'width' | 'height'>
type SceneText = Pick<ExcalidrawTextElement,
  'type' | 'id' | 'containerId' | 'fontFamily' | 'textAlign' | 'verticalAlign' | 'strokeColor' | 'text' | 'originalText' | 'fontSize'
> & Bounds & { lineHeight: number }
type SceneArrow = Pick<ExcalidrawArrowElement,
  'id' | 'type' | 'elbowed' | 'startBinding' | 'endBinding' | 'startArrowhead' | 'endArrowhead' | 'boundElements' | 'strokeColor' | 'roughness'
> & Bounds & { points: Point[] }

const palette = {
  rectangle: { strokeColor: '#1971c2', backgroundColor: '#d0ebff' },
  diamond: { strokeColor: '#8f4b10', backgroundColor: '#ffec99' },
  ellipse: { strokeColor: '#087f5b', backgroundColor: '#c3fae8' },
} satisfies Record<Shape, Pick<ExcalidrawFlowchartNodeElement, 'strokeColor' | 'backgroundColor'>>

const FONT_FAMILY_HELVETICA = 2
const LINE_HEIGHT = 1.15
const GAP = 6

function measureText(originalText: string, fontSize: number, maxWidth: number) {
  const lines = []
  let width = 0
  // Nitro has no canvas. Estimate line breaks in pixels before the editor restores the scene.
  for (const paragraph of originalText.replaceAll(/\r\n?/g, '\n').replaceAll('\t', '  ').split('\n')) {
    let line = ''
    let lineWidth = 0
    for (const char of paragraph) {
      const charWidth = fontSize * (char === ' ' ? 0.3 : /^[\x00-\x7F]$/.test(char) && !'MW@%'.includes(char) ? 0.62 : 1)
      if (line && lineWidth + charWidth > maxWidth) {
        lines.push(line)
        width = Math.max(width, lineWidth)
        line = ''
        lineWidth = 0
      }
      line += char
      lineWidth += charWidth
    }
    lines.push(line)
    width = Math.max(width, lineWidth)
  }
  return { text: lines.join('\n'), originalText, width, height: lines.length * fontSize * LINE_HEIGHT, fontSize }
}

function textElement(label: ReturnType<typeof measureText>, id: string, containerId: string, [x, y]: Point) {
  return {
    ...label, id, type: 'text', containerId, x: x - label.width / 2, y: y - label.height / 2,
    fontFamily: FONT_FAMILY_HELVETICA, textAlign: 'center', verticalAlign: 'middle', strokeColor: '#1e1e1e',
    lineHeight: LINE_HEIGHT,
  } satisfies SceneText
}

function layoutNodes(nodes: Diagram['nodes']) {
  const byId = new Map<string, ReturnType<typeof createNode>>()
  const rowHeights = Array<number>(GRID_SIZE).fill(0)
  const occupied = new Set<string>()
  for (const node of nodes) {
    const cell = `${node.column},${node.row}`
    if (byId.has(node.id)) throw new MemoError('bad_request', `중복 노드 ID 「${node.id}」`)
    if (occupied.has(cell)) throw new MemoError('bad_request', `같은 위치에 노드가 두 개 있습니다 (${cell})`)

    const layout = createNode(node)
    occupied.add(cell)
    rowHeights[node.row] = Math.max(rowHeights[node.row] ?? 0, layout.shape.height)
    byId.set(node.id, layout)
  }

  let nextTop = 0
  const rowCenters = rowHeights.map(height => {
    const center = nextTop + height / 2
    nextTop += height + 76
    return center
  })
  for (const { row, shape } of byId.values()) {
    shape.y = (rowCenters[row] ?? 0) - shape.height / 2
  }
  return byId
}

function createNode(node: Diagram['nodes'][number]) {
  const label = measureText(node.label, 18, node.shape === 'rectangle' ? 144 : 120)
  const labelId = ulid()
  const width = node.shape === 'diamond' ? 210 : 180
  const height = Math.max(66, label.height * (node.shape === 'diamond' ? 2.6 : 1.55) + 16)
  const boundElements: BoundElement[] = [{ id: labelId, type: 'text' }]
  const shape = {
    id: ulid(), type: node.shape, x: node.column * 294 - width / 2, y: 0, width, height,
    ...palette[node.shape], fillStyle: 'solid' as const, roughness: 0,
    boundElements, customData: { [MCP_DIAGRAM_MARKER]: true },
  }
  return { row: node.row, shape, label, labelId }
}

function center({ x, y, width, height }: Bounds): Point {
  return [x + width / 2, y + height / 2]
}

function bindingPoint(shape: Bounds & { type: Shape }, [targetX, targetY]: Point): Point {
  const [x, y] = center(shape)
  const dx = targetX - x
  const dy = targetY - y
  const fx = Math.abs(dx) / (shape.width / 2)
  const fy = Math.abs(dy) / (shape.height / 2)
  const boundary = shape.type === 'ellipse' ? Math.hypot(fx, fy)
    : shape.type === 'diamond' ? fx + fy : Math.max(fx, fy)
  const scale = 1 / boundary + GAP / Math.hypot(dx, dy)
  return [x + dx * scale, y + dy * scale]
}

function pointBinding(elementId: string): PointBinding {
  return { elementId, focus: 0, gap: GAP }
}

function edgePoints(start: ReturnType<typeof createNode>['shape'], end: typeof start): [Point, Point, ...Point[]] {
  if (start !== end) return [bindingPoint(start, center(end)), bindingPoint(end, center(start))]
  const [x, y] = center(start)
  const right = x + start.width / 2
  const top = y - start.height / 2
  return [[right + GAP, y], [right + 34, y], [right + 34, top - 26], [x, top - 26], [x, top - GAP]]
}

function createEdge(edge: Diagram['edges'][number], byId: ReturnType<typeof layoutNodes>) {
  const start = byId.get(edge.from)?.shape
  const end = byId.get(edge.to)?.shape
  if (!start || !end) throw new MemoError('bad_request', `없는 노드를 연결할 수 없습니다 「${edge.from}」 → 「${edge.to}」`)

  const id = ulid()
  const [origin, ...tail] = edgePoints(start, end)
  const [x, y] = origin
  const points: Point[] = [[0, 0], ...tail.map(([px, py]): Point => [px - x, py - y])]
  const xs = points.map(([px]) => px)
  const ys = points.map(([, py]) => py)
  const left = Math.min(...xs)
  const top = Math.min(...ys)
  const width = Math.max(...xs) - left
  const height = Math.max(...ys) - top
  const label = edge.label ? measureText(edge.label, 16, 96) : null
  const labelId = label ? ulid() : null
  const boundElements: BoundElement[] = labelId ? [{ id: labelId, type: 'text' }] : []
  const arrow = {
    id, type: 'arrow', x, y, points, width, height,
    elbowed: false, startBinding: pointBinding(start.id), endBinding: pointBinding(end.id),
    startArrowhead: null, endArrowhead: 'arrow', boundElements, strokeColor: '#1e1e1e', roughness: 0,
  } satisfies SceneArrow
  start.boundElements.push({ id, type: 'arrow' })
  if (end !== start) end.boundElements.push({ id, type: 'arrow' })
  // The arrow's origin is its first point, which can sit at any corner of its bounds.
  const labelPosition = center({ x: x + left, y: y + top, width, height })
  return label && labelId ? [arrow, textElement(label, labelId, id, labelPosition)] : [arrow]
}

export function buildDiagramBlock({ height, nodes, edges }: Diagram) {
  const byId = layoutNodes(nodes)
  const arrows = edges.flatMap(edge => createEdge(edge, byId))
  const elements = [...byId.values()].flatMap(({ shape, label, labelId }) => [
    shape, textElement(label, labelId, shape.id, center(shape)),
  ])
  const scene = JSON.stringify({
    type: 'excalidraw', version: 2, source: 'personal-memo-mcp', files: {},
    elements: [...elements, ...arrows],
  })
  return drawingMarkdown(createDrawing({ height }, scene).attrs.drawing)
}
