/**
 * BetterTouchTool(BTT) · Floe · Raycast · macOS 단축어 · PWA shortcuts 등 외부 런처용 URL 딥링크 액션.
 *
 * - `/new` 또는 `/?action=new` (`?folder=...&title=...&text=...` 지원, `content`/`body` 별칭 허용)
 * - `/?action=search`
 * - `/?action=todos` (별칭 `todo`, 직접 경로 `/todo`)
 * - `/?action=calendar` (별칭 `today`, 직접 경로 `/calendar`)
 */
import { MAX_MEMO_CONTENT_LENGTH } from '#shared/types/memo'

export type UrlAction =
  | { kind: 'new'; folder: string; title: string; content: string }
  | { kind: 'search' }
  | { kind: 'todos' }
  | { kind: 'calendar' }

export interface LauncherUrlItem {
  id: 'new' | 'floe' | 'search' | 'todos' | 'calendar'
  label: string
  path: string
}

export const LAUNCHER_URLS: readonly LauncherUrlItem[] = [
  { id: 'new', label: '새 메모', path: '/new' },
  { id: 'floe', label: 'Floe 빠른 메모', path: '/new?text={text}' },
  { id: 'search', label: '빠른 검색', path: '/?action=search' },
  { id: 'todos', label: '할 일', path: '/todo' },
  { id: 'calendar', label: '캘린더', path: '/calendar' },
]

const MAX_FOLDER_LENGTH = 500
const MAX_TITLE_LENGTH = 200
const MAX_DERIVED_TITLE_LENGTH = 80

type QueryValue = string | null | undefined | readonly (string | null | undefined)[]
export type QueryRecord = Record<string, QueryValue>

function firstQueryString(value: QueryValue): string {
  const raw = Array.isArray(value) ? value[0] : value
  return typeof raw === 'string' ? raw : ''
}

/** URL 쿼리의 folder 파라미터를 안전하게 정규화한다. */
export function sanitizeActionFolder(raw: QueryValue): string {
  const cleaned = firstQueryString(raw)
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .trim()
    .replace(/^\/+|\/+$/g, '')
  return cleaned.slice(0, MAX_FOLDER_LENGTH)
}

/** URL 쿼리의 title 파라미터를 안전하게 정규화한다 (개행 제거, 200자 상한). */
export function sanitizeActionTitle(raw: QueryValue): string {
  const cleaned = firstQueryString(raw)
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return cleaned.slice(0, MAX_TITLE_LENGTH)
}

/** URL 쿼리의 text/content/body 파라미터를 줄바꿈을 보존하며 안전하게 정규화한다. */
export function sanitizeActionText(raw: QueryValue): string {
  const cleaned = firstQueryString(raw)
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .trim()
  return cleaned.slice(0, MAX_MEMO_CONTENT_LENGTH)
}

/** 본문 첫 줄에서 파일명·표시에 안전한 제목을 추출한다. */
export function deriveTitleFromText(line: string): string {
  return line
    .replace(/^#{1,6}\s+/, '')
    .replace(/[\\/\0:*?"<>|]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+/, '')
    .trim()
    .slice(0, MAX_DERIVED_TITLE_LENGTH)
    .trim()
}

/**
 * `?title` 과 `?text`(또는 `content`/`body`) 조합을 새 메모의 `{ title, content }` 로 해석한다.
 *
 * - `title` 이 명시되면 그대로 쓰고 `text` 는 전체 본문으로 둔다.
 * - `title` 이 없고 `text` 가 여러 줄이며 첫 줄이 제목 길이 이내면 첫 줄을 제목, 나머지 줄을 본문으로 나눈다.
 * - `title` 이 없고 `text` 가 한 줄이거나 첫 줄이 길어 잘리면 첫 줄에서 제목을 뽑되 전체 `text` 를 본문에 그대로 남긴다.
 */
export function resolveNewMemoPayload(input: { title: string; text: string }): { title: string; content: string } {
  const explicitTitle = sanitizeActionTitle(input.title)
  const normalizedText = sanitizeActionText(input.text)

  if (explicitTitle) {
    return { title: explicitTitle, content: normalizedText }
  }
  if (!normalizedText) {
    return { title: '', content: '' }
  }

  const lines = normalizedText.split('\n')
  const firstIndex = lines.findIndex((line) => line.trim().length > 0)
  if (firstIndex < 0) return { title: '', content: '' }

  const firstLine = lines[firstIndex]!.trim()
  const rest = lines.slice(firstIndex + 1).join('\n').replace(/^\n+/, '').trimEnd()
  const derivedTitle = deriveTitleFromText(firstLine)
  const headingStripped = firstLine.replace(/^#{1,6}\s+/, '').trim()
  const fitsTitleWithoutTruncation = headingStripped.length <= MAX_DERIVED_TITLE_LENGTH

  if (rest && derivedTitle && fitsTitleWithoutTruncation) {
    return { title: derivedTitle, content: rest }
  }

  return { title: derivedTitle, content: normalizedText }
}

function readRawActionText(query: QueryRecord): string {
  for (const key of ['text', 'content', 'body'] as const) {
    const value = firstQueryString(query[key])
    if (value) return value
  }
  return ''
}

/** `/new` 또는 `/?action=...` 쿼리에서 URL 액션을 파싱한다. 해당 없으면 null. */
export function parseUrlAction(path: string, query: QueryRecord): UrlAction | null {
  if (path === '/new') {
    const payload = resolveNewMemoPayload({
      title: firstQueryString(query.title),
      text: readRawActionText(query),
    })
    return {
      kind: 'new',
      folder: sanitizeActionFolder(query.folder),
      title: payload.title,
      content: payload.content,
    }
  }
  if (path !== '/') return null
  const action = firstQueryString(query.action).trim().toLowerCase()
  if (!action) return null
  if (action === 'new') {
    const payload = resolveNewMemoPayload({
      title: firstQueryString(query.title),
      text: readRawActionText(query),
    })
    return {
      kind: 'new',
      folder: sanitizeActionFolder(query.folder),
      title: payload.title,
      content: payload.content,
    }
  }
  if (action === 'search') return { kind: 'search' }
  if (action === 'todos' || action === 'todo') return { kind: 'todos' }
  if (action === 'calendar' || action === 'today') return { kind: 'calendar' }
  return null
}

/** `action` 관련 파라미터만 제거한 나머지 쿼리를 돌려준다. */
export function stripActionQuery(query: QueryRecord): Record<string, string | string[]> {
  const next: Record<string, string | string[]> = {}
  for (const [key, value] of Object.entries(query)) {
    if (key === 'action' || key === 'folder' || key === 'title' || key === 'text' || key === 'content' || key === 'body') continue
    if (typeof value === 'string') next[key] = value
    else if (Array.isArray(value)) {
      const items = value.filter((item): item is string => typeof item === 'string')
      if (items.length) next[key] = items
    }
  }
  return next
}

/** 외부 런처용 절대 URL 을 조립한다. */
export function buildLauncherUrl(origin: string, path: string): string {
  const base = origin.replace(/\/+$/, '')
  return `${base}${path.startsWith('/') ? path : `/${path}`}`
}

export type CreateGuardResult<T> =
  | { status: 'executed'; value: T }
  | { status: 'busy' }
  | { status: 'duplicate' }

/**
 * `/new` 및 `/?action=new` 의 중복 메모 생성을 막는 멱등 가드.
 *
 * - 동시에 두 번 진입(마운트 중복·빠른 재호출)하면 in-flight 상태에서 차단한다.
 * - 동일한 실행 토큰(같은 history entry / 직전 완료 토큰)이 재실행되면 duplicate 로 차단한다.
 * - 실패 시에는 토큰을 소비하지 않아 사용자의 수동 재시도를 허용한다.
 */
export function createActionGuard(options: { maxHistory?: number } = {}) {
  const maxHistory = options.maxHistory ?? 16
  let inFlight = false
  const completedTokens: string[] = []
  const completedSet = new Set<string>()

  async function run<T>(token: string, task: () => Promise<T>): Promise<CreateGuardResult<T>> {
    if (inFlight) return { status: 'busy' }
    if (completedSet.has(token)) return { status: 'duplicate' }
    inFlight = true
    try {
      const value = await task()
      completedSet.add(token)
      completedTokens.push(token)
      while (completedTokens.length > maxHistory) {
        const oldest = completedTokens.shift()
        if (oldest !== undefined) completedSet.delete(oldest)
      }
      return { status: 'executed', value }
    } finally {
      inFlight = false
    }
  }

  function isInFlight() {
    return inFlight
  }

  function hasCompleted(token: string) {
    return completedSet.has(token)
  }

  function reset() {
    inFlight = false
    completedTokens.length = 0
    completedSet.clear()
  }

  return { run, isInFlight, hasCompleted, reset }
}

/** `/new` 페이지 재마운트·중복 진입 간에도 공유되는 모듈 단위 멱등 가드. */
export const newMemoActionGuard = createActionGuard()

/**
 * 새 메모를 만든 직후 해당 메모 화면(`/m/:id`)에서 제목 또는 본문에 자동 포커스하기 위한 일회성 신호.
 * Nuxt `useState` 에 의존하지 않아 SPA 환경과 Node Vitest 환경 모두에서 안전하게 동작한다.
 */
let pendingAutofocusMemoId: string | null = null

export function requestMemoAutofocus(id: string) {
  pendingAutofocusMemoId = id
}

export function consumeMemoAutofocus(id: string): boolean {
  if (pendingAutofocusMemoId !== id) return false
  pendingAutofocusMemoId = null
  return true
}

export function clearMemoAutofocus() {
  pendingAutofocusMemoId = null
}

/** `/?action=search` 진입 시 QuickSwitch 마운트 전에도 열기 요청을 유지하는 일회성 신호. */
let pendingQuickSearch = false

export function requestPendingQuickSearch() {
  pendingQuickSearch = true
}

export function consumePendingQuickSearch(): boolean {
  if (!pendingQuickSearch) return false
  pendingQuickSearch = false
  return true
}
