import { Node } from '@tiptap/core'
import type { MatrixPoint } from '@junjak-personal/design-system-vue'
import type {
  SakeTastePoint, TastingBeverage, TastingExtraAttribute, TastingNotes, TastingProfileProps, TastingScores, WhiskyStageNotes,
} from '@junjak-personal/design-system-vue/charts'
import { z } from 'zod'
import { drawingAttribute as escapeAttribute } from '../../shared/utils/memo-drawing'

export const TASTE_CHART_TYPE = 'memoTasteChart'

const tasteChartKind = z.enum(['beer', 'sake', 'whisky']) satisfies z.ZodType<TastingBeverage>

export const tasteChartLabels = { beer: '맥주', sake: '니혼슈', whisky: '위스키' } satisfies Record<TastingBeverage, string>

const previousAxes = {
  beer: { x: '바디감', y: '홉 향' },
  sake: { x: '맛의 진함', y: '향의 세기' },
  whisky: { x: '맛의 진함', y: '스모키함' },
} satisfies Record<TastingBeverage, { x: string; y: string }>

const matrixLevel = z.literal([1, 2, 3, 4, 5])
const matrixPoint = z.strictObject({ x: matrixLevel, y: matrixLevel }) satisfies z.ZodType<MatrixPoint>
const sakePoint = matrixPoint.extend({ axes: z.literal('dryness-body') }) satisfies z.ZodType<SakeTastePoint>
const attributeKey = z.string().regex(/^[a-z\d][a-z\d-]*$/i).refine(key => !Object.hasOwn(Object.prototype, key))
const attributeBase = { key: attributeKey, label: z.string().min(1), hidden: z.boolean().optional() }
const attribute = z.discriminatedUnion('group', [
  z.strictObject({
    ...attributeBase,
    group: z.literal('aroma'),
    color: z.string().regex(/^#(?:[\da-f]{3}|[\da-f]{6}|[\da-f]{8})$/i).optional(),
  }),
  z.strictObject({ ...attributeBase, group: z.literal('palate') }),
]) satisfies z.ZodType<TastingExtraAttribute>
const whiskyStages = z.strictObject({
  nose: z.string().optional(),
  palate: z.string().optional(),
  finish: z.string().optional(),
}) satisfies z.ZodType<WhiskyStageNotes>
const profileFields = {
  version: z.literal(2),
  previousPoint: matrixPoint.optional(),
  scores: z.record(attributeKey, z.literal([0, 1, 2, 3, 4, 5])) satisfies z.ZodType<TastingScores>,
  notes: z.record(attributeKey, z.string()) satisfies z.ZodType<TastingNotes>,
  attributes: z.array(attribute),
}
const tasteProfile = z.discriminatedUnion('kind', [
  z.strictObject({ ...profileFields, kind: z.literal('beer') }),
  z.strictObject({ ...profileFields, kind: z.literal('sake'), sakePoint: sakePoint.nullable() }),
  z.strictObject({ ...profileFields, kind: z.literal('whisky'), whiskyStageNotes: whiskyStages }),
])

export type TasteProfile = z.infer<typeof tasteProfile>
export type TasteProfileChange = Partial<Pick<
  TastingProfileProps, 'scores' | 'notes' | 'attributes' | 'sakePoint' | 'whiskyStageNotes'
>>

export function parseTasteChartKind(value: string) {
  const result = tasteChartKind.safeParse(value)
  return result.success ? result.data : null
}

export function parseTasteChart(marker: string): TasteProfile | null {
  if (marker.startsWith('{')) {
    try {
      const parsed: unknown = JSON.parse(marker)
      const result = tasteProfile.safeParse(parsed)
      return result.success ? result.data : null
    } catch {
      return null
    }
  }
  const match = /^([a-z]+)(?::([1-5]):([1-5]))?$/.exec(marker)
  if (!match?.[1]) return null
  const kind = parseTasteChartKind(match[1])
  if (!kind) return null
  const profile = emptyTasteProfile(kind)
  if (!match[2]) return profile
  const point = matrixPoint.safeParse({ x: Number(match[2]), y: Number(match[3]) })
  if (!point.success) return null
  const { x, y } = point.data
  const previousPoint = point.data
  if (profile.kind === 'beer') return { ...profile, previousPoint, scores: { body: x, hopAroma: y } }
  if (profile.kind === 'whisky') return { ...profile, previousPoint, scores: { smoke: y } }
  return { ...profile, previousPoint }
}

export function previousTasteSummary(profile: TasteProfile) {
  if (!profile.previousPoint) return ''
  const { x, y } = profile.previousPoint
  const axes = previousAxes[profile.kind]
  return `${axes.y} ${y}/5 · ${axes.x} ${x}/5`
}

export function emptyTasteProfile(kind: TastingBeverage): TasteProfile {
  const fields = { version: 2 as const, scores: {}, notes: {}, attributes: [] }
  if (kind === 'sake') return { ...fields, kind, sakePoint: null }
  if (kind === 'whisky') return { ...fields, kind, whiskyStageNotes: {} }
  return { ...fields, kind }
}

export function editTasteProfile(profile: TasteProfile, changes: TasteProfileChange) {
  const result = tasteProfile.safeParse({ ...profile, ...changes })
  return result.success ? result.data : null
}

export function tasteChartMarker(chart: TasteProfile) {
  return JSON.stringify(chart)
}

export function tasteChartMarkdown(marker: string) {
  return `<div data-memo-taste-chart="${escapeAttribute(marker)}"></div>`
}

function chartMarker(attrs: Record<string, unknown> | undefined) {
  return typeof attrs?.chart === 'string' ? attrs.chart : ''
}

export function createTasteChart() {
  return { type: TASTE_CHART_TYPE, attrs: { chart: tasteChartMarker(emptyTasteProfile('sake')) } }
}

export const MemoTasteChart = Node.create({
  name: TASTE_CHART_TYPE,
  group: 'block',
  atom: true,
  addAttributes() {
    return {
      chart: {
        default: createTasteChart().attrs.chart,
        parseHTML: element => element.getAttribute('data-memo-taste-chart') ?? '',
        renderHTML: attrs => ({ 'data-memo-taste-chart': chartMarker(attrs) }),
      },
    }
  },
  parseHTML() {
    return [{ tag: 'div[data-memo-taste-chart]' }]
  },
  renderHTML({ HTMLAttributes }) {
    return ['div', HTMLAttributes]
  },
  markdownTokenizer: {
    name: 'memoTasteChartHtml',
    level: 'block',
    start: source => source.search(/<div\s+data-memo-taste-chart\s*=/i),
    tokenize(source) {
      const match = /^ {0,3}<div\s+data-memo-taste-chart\s*=\s*(?:"[^"]*"|'[^']*')\s*><\/div>[\t ]*(?:\n|$)/i.exec(source)
      return match ? { type: 'html', raw: match[0], text: match[0], block: true } : undefined
    },
  },
  renderMarkdown(node) {
    return tasteChartMarkdown(chartMarker(node.attrs))
  },
})
