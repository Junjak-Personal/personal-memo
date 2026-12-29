import { isDateString, kstDay, nowKst } from '#shared/utils/memo-date'
import { isRelativeSrc } from '#shared/utils/asset-path'
import { cleanTags } from '#shared/utils/tags'

export const BLOG_CATEGORIES = ['Web', 'Diary', 'Travel', 'Tasting', 'Game', 'Music'] as const
export type BlogCategory = (typeof BLOG_CATEGORIES)[number]

export interface BlogExportMemoInput {
  title: string
  content: string
  folder?: string
  tags?: string[]
  date?: string | null
  created?: string | null
  category?: BlogCategory
  now?: Date
}

export type AstroExportWarningKind = 'drawing' | 'taste-chart' | 'columns' | 'attachment' | 'image'

export interface AstroExportWarning {
  kind: AstroExportWarningKind
  count: number
  label: string
}

export interface AstroExportResult {
  markdown: string
  category: BlogCategory
  created: string
  warnings: AstroExportWarning[]
}

const CATEGORY_RULES: ReadonlyArray<{ category: BlogCategory; keywords: readonly string[] }> = [
  { category: 'Tasting', keywords: ['시음', '사케', '니혼슈', '위스키', '맥주', '와인', 'tasting', 'sake', 'nihonshu', 'whisky', 'beer'] },
  { category: 'Travel', keywords: ['여행', '도도부현', '일본여행', '출장', 'travel', 'trip'] },
  { category: 'Music', keywords: ['음악', '가사', '노래', '앨범', 'music', 'lyrics', 'jpop', 'kpop'] },
  { category: 'Game', keywords: ['게임', '명일방주', 'arknights', 'game', 'gaming'] },
  { category: 'Diary', keywords: ['일기', '회고', '일상', '메모', 'diary', 'journal'] },
]

/** 폴더·제목·태그·본문 블록을 보고 astro-blog 기본 카테고리를 추정한다. */
export function inferBlogCategory(input: Partial<Pick<BlogExportMemoInput, 'folder' | 'title' | 'tags' | 'content'>>): BlogCategory {
  if (/<div\b[^>]*\bdata-memo-taste-chart\s*=/i.test(input.content ?? '')) return 'Tasting'
  const haystack = [input.folder ?? '', input.title ?? '', ...(input.tags ?? [])].join(' ').toLowerCase()
  for (const rule of CATEGORY_RULES) {
    if (rule.keywords.some(keyword => haystack.includes(keyword))) return rule.category
  }
  return 'Web'
}

/** Orca / Claude 에 바로 붙여 넣을 1줄 발행 요청 프롬프트. */
export function buildAgentPublishPrompt(input: { memoUrl: string; title: string; category: BlogCategory }): string {
  const title = input.title.trim().replace(/\s+/g, ' ')
  const label = title ? ` (${title})` : ''
  return `${input.memoUrl}${label} 메모를 astro-blog ${input.category} 카테고리 초안 PR로 발행해줘.`
}

function resolveCreatedDate(date: string | null | undefined, created: string | null | undefined, now?: Date): string {
  if (date && isDateString(date)) return date
  if (created) {
    const prefix = created.slice(0, 10)
    if (isDateString(prefix)) return prefix
  }
  return kstDay(nowKst(now)) ?? nowKst(now).slice(0, 10)
}

function yamlScalar(value: string): string {
  if (
    value.length > 0
    && !/^\s|\s$/.test(value)
    && !/^[-?:,[\]{}#&*!|>'"%@`]/.test(value)
    && !/[:#[\]{}\r\n]/.test(value)
    && !/^(?:true|false|null|~|[-+]?\d+(?:\.\d+)?)$/i.test(value)
  ) {
    return value
  }
  return JSON.stringify(value)
}

/**
 * 코드 펜스·인라인 코드를 건드리지 않고 일반 본문 구간에만 변환 함수를 적용한다.
 */
function transformOutsideCode(source: string, transform: (chunk: string) => string): string {
  const lines = source.split('\n')
  const out: string[] = []
  let buffer: string[] = []
  let fence: { marker: string; length: number } | null = null

  const flush = () => {
    if (!buffer.length) return
    out.push(transformInlineAware(buffer.join('\n'), transform))
    buffer = []
  }

  for (const line of lines) {
    const body = line.replace(/^(?: {0,3}> ?)+/, '')
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(body)
    if (fence) {
      out.push(line)
      if (marker && marker[1]![0] === fence.marker && marker[1]!.length >= fence.length && !marker[2]!.trim()) {
        fence = null
      }
      continue
    }
    if (marker && !(marker[1]![0] === '`' && marker[2]!.includes('`'))) {
      flush()
      fence = { marker: marker[1]![0]!, length: marker[1]!.length }
      out.push(line)
      continue
    }
    buffer.push(line)
  }
  flush()
  return out.join('\n')
}

function transformInlineAware(segment: string, transform: (chunk: string) => string): string {
  let out = ''
  let plainStart = 0
  for (let i = 0; i < segment.length;) {
    if (segment[i] === '\\') {
      i += 2
      continue
    }
    if (segment[i] !== '`') {
      i++
      continue
    }
    let end = i + 1
    while (segment[end] === '`') end++
    const run = segment.slice(i, end)
    let close = segment.indexOf(run, end)
    while (close !== -1 && (segment[close - 1] === '`' || segment[close + run.length] === '`')) {
      close = segment.indexOf(run, close + run.length)
    }
    if (close === -1) {
      i = end
      continue
    }
    if (i > plainStart) out += transform(segment.slice(plainStart, i))
    out += segment.slice(i, close + run.length)
    i = close + run.length
    plainStart = i
  }
  if (plainStart < segment.length) out += transform(segment.slice(plainStart))
  return out
}

const DRAWING_BLOCK = /<div\b[^>]*\bdata-memo-drawing\s*=\s*(?:"[^"]*"|'[^']*')[^>]*><\/div>/gi
const TASTE_CHART_BLOCK = /<div\b[^>]*\bdata-memo-taste-chart\s*=\s*(?:"[^"]*"|'[^']*')[^>]*><\/div>/gi
const COLUMNS_OPEN = /<div\b[^>]*\bdata-memo-columns\s*=\s*(?:"[234]"|'[234]')[^>]*>/gi
const MEMO_MD_LINK = /(?<!!)\[([^\]]+)\]\(\s*(?:<\/m\/[^<>\n]+>|\/m\/[^\s()]+)(?:\s+(?:"[^"\n]*"|'[^'\n]*'))?\s*\)/g
const MEMO_HTML_LINK = /<a\b[^>]*\bhref\s*=\s*(?:"\/m\/[^"]*"|'\/m\/[^']*')[^>]*>([\s\S]*?)<\/a>/gi
const ATTACHMENT_MD_LINK = /(?<!!)\[([^\]]+)\]\(\s*(?:<\/api\/attachments\/[^<>\n]+>|\/api\/attachments\/[^\s()]+)(?:\s+(?:"[^"\n]*"|'[^'\n]*'))?\s*\)/g
const VOID_IMG_TAG = /<img\b((?:[^>"']|"[^"]*"|'[^']*')*?)(?<!\/)>/gi
const VOID_BR_TAG = /<br(\s*)>/gi
const MD_IMAGE_SRC = /!\[[^\]]*\]\(\s*(?:<([^<>\n]*)>|([^\s()]+))(?:\s+(?:"[^"\n]*"|'[^'\n]*'))?\s*\)/g
const HTML_IMG_SRC = /<img\b[^>]*\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)')[^>]*>/gi

/**
 * 메모 본문을 astro-blog frontmatter + MDX 호환 본문으로 정리한다 (순수 클라이언트 유틸).
 */
export function formatAstroMarkdown(input: BlogExportMemoInput): AstroExportResult {
  const title = input.title.trim() || '제목 없음'
  const category = input.category ?? inferBlogCategory(input)
  const created = resolveCreatedDate(input.date, input.created, input.now)
  const tags = cleanTags(input.tags ?? [])

  const counts: Record<AstroExportWarningKind, number> = {
    drawing: 0,
    'taste-chart': 0,
    columns: 0,
    attachment: 0,
    image: 0,
  }

  const normalizedBody = transformOutsideCode(input.content.replace(/\r\n?/g, '\n'), (chunk) => {
    let next = chunk

    next = next.replace(DRAWING_BLOCK, () => {
      counts.drawing++
      return '{/* TODO(blog): Excalidraw 다이어그램을 Mermaid 또는 이미지로 변환하세요 */}'
    })

    next = next.replace(TASTE_CHART_BLOCK, () => {
      counts['taste-chart']++
      return '{/* TODO(blog): 시음 차트 데이터를 Tasting frontmatter/본문으로 옮기세요 */}'
    })

    next = next.replace(COLUMNS_OPEN, (match) => {
      counts.columns++
      return `{/* TODO(blog): 다단 레이아웃(data-memo-columns)을 일반 문단으로 정리하세요 */}\n${match}`
    })

    next = next.replace(MEMO_MD_LINK, (_match, label: string) => label)
    next = next.replace(MEMO_HTML_LINK, (_match, label: string) => label)

    next = next.replace(ATTACHMENT_MD_LINK, (_match, label: string) => {
      counts.attachment++
      return label
    })

    next = next.replace(VOID_IMG_TAG, (_match, attrs: string) => `<img${attrs.trimEnd()} />`)
    next = next.replace(VOID_BR_TAG, '<br />')

    for (const match of next.matchAll(MD_IMAGE_SRC)) {
      const src = match[1] ?? match[2] ?? ''
      if (isRelativeSrc(src) && /(?:^|\/)assets\/[^/]+$/.test(src)) counts.image++
    }
    for (const match of next.matchAll(HTML_IMG_SRC)) {
      const src = match[1] ?? match[2] ?? ''
      if (isRelativeSrc(src) && /(?:^|\/)assets\/[^/]+$/.test(src)) counts.image++
    }

    return next
  })

  const frontmatterLines = [
    '---',
    `title: ${yamlScalar(title)}`,
    `category: ${category}`,
    `created: ${created}`,
  ]
  if (tags.length) {
    frontmatterLines.push(`tags: [${tags.map(yamlScalar).join(', ')}]`)
  }
  frontmatterLines.push('---')

  const body = normalizedBody.trimEnd()
  const markdown = body ? `${frontmatterLines.join('\n')}\n\n${body}\n` : `${frontmatterLines.join('\n')}\n`

  const warnings: AstroExportWarning[] = []
  if (counts.image) warnings.push({ kind: 'image', count: counts.image, label: `이미지 ${counts.image}건` })
  if (counts.drawing) warnings.push({ kind: 'drawing', count: counts.drawing, label: `다이어그램 ${counts.drawing}건` })
  if (counts['taste-chart']) warnings.push({ kind: 'taste-chart', count: counts['taste-chart'], label: `시음 차트 ${counts['taste-chart']}건` })
  if (counts.columns) warnings.push({ kind: 'columns', count: counts.columns, label: `다단 블록 ${counts.columns}건` })
  if (counts.attachment) warnings.push({ kind: 'attachment', count: counts.attachment, label: `첨부파일 ${counts.attachment}건 제외` })

  return { markdown, category, created, warnings }
}
