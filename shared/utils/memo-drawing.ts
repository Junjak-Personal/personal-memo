import { z } from 'zod'

export const MIN_DRAWING_SIZE = 240
export const MAX_DRAWING_SIZE = 1600
export const DEFAULT_DRAWING_HEIGHT = 420
export const DRAWING_TYPE = 'memoDrawing'
export const MCP_DIAGRAM_MARKER = 'memoMcpDiagram'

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

export function createDrawing({ height }: DrawingSize, scene: string | null = null) {
  return { type: DRAWING_TYPE, attrs: { drawing: JSON.stringify({ version: 1, height, scene } satisfies DrawingRecord) } }
}

export function drawingAttribute(value: string) {
  return value.replaceAll('&', '&amp;').replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replaceAll('\r', '&#13;').replaceAll('\n', '&#10;')
}

export function drawingMarkdown(raw: string) {
  return `<div data-memo-drawing="${drawingAttribute(raw)}"></div>`
}
