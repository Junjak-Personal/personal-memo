/**
 * 신뢰 경계 — 요청 본문은 화면이 만들지만 통째로 믿지 않는다. 여기서 좁히고 안쪽으로는 좁힌 타입만 보낸다.
 */
import { MAX_MEMO_CONTENT_LENGTH, type CreateMemoInput, type FolderOrder, type MemoInput, type UpdateMemoInput } from '../../shared/types/memo'
import { isDateString } from '../../shared/utils/memo-date'
import { MAX_ORDER_ITEMS } from '../../shared/utils/order'
import { cleanTags, MAX_TAG_LENGTH, MAX_TAGS } from '../../shared/utils/tags'
import { isTodoPriority } from '../../shared/utils/todo'
import { MemoError } from './errors'

const MAX_TITLE = 200

type Body = Record<string, unknown>

function bad(message: string): never {
  throw new MemoError('bad_request', message)
}

function asBody(raw: unknown): Body {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) bad('요청 본문이 객체가 아닙니다')
  return raw as Body
}

export function str(body: Body, key: string, max: number) {
  const v = body[key]
  if (typeof v !== 'string') bad(`${key}: 문자열이어야 합니다`)
  if (v.length > max) bad(`${key}: ${max}자를 넘습니다`)
  return v
}

function dateOrNull(body: Body, key: string) {
  const v = body[key]
  if (v === null || v === undefined || v === '') return null
  if (typeof v !== 'string' || !isDateString(v)) bad(`${key}: YYYY-MM-DD 형식의 날짜여야 합니다`)
  return v
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((v) => typeof v === 'string')
}

/** 없으면 undefined — 수정에서는 «그대로 둔다», 새 메모에서는 «태그 없음» */
function tagsOrUndefined(body: Body, key: string) {
  const v = body[key]
  if (v === undefined) return undefined
  if (!isStringArray(v)) bad(`${key}: 문자열 배열이어야 합니다`)
  const tags = cleanTags(v)
  if (tags.length > MAX_TAGS) bad(`태그는 ${MAX_TAGS}개까지입니다`)
  for (const tag of tags) {
    if (tag.length > MAX_TAG_LENGTH) bad(`태그는 ${MAX_TAG_LENGTH}자까지입니다: ${tag.slice(0, 20)}…`)
    if (/\p{Cc}/u.test(tag)) bad('태그에 쓸 수 없는 문자가 있습니다')
  }
  return tags
}

function memoInput(body: Body): MemoInput {
  const title = str(body, 'title', MAX_TITLE).trim()
  const content = str(body, 'content', MAX_MEMO_CONTENT_LENGTH)
  const date = dateOrNull(body, 'date')
  let dateEnd = dateOrNull(body, 'dateEnd')
  if (dateEnd && !date) bad('끝 날짜만 있고 시작 날짜가 없습니다')
  if (date && dateEnd && dateEnd < date) bad('끝 날짜가 시작 날짜보다 앞섭니다')
  // 하루짜리는 끝 날짜를 두지 않는다 — 같은 뜻을 두 가지로 적지 않기 위해
  if (dateEnd === date) dateEnd = null
  return { title, content, date, dateEnd, tags: tagsOrUndefined(body, 'tags') }
}

export function parseCreateInput(raw: unknown): CreateMemoInput {
  const body = asBody(raw)
  const folder = body.folder ?? ''
  if (typeof folder !== 'string') bad('folder: 문자열이어야 합니다')
  const done = body.done
  if (done !== undefined && typeof done !== 'boolean') bad('done: true 나 false 여야 합니다')
  const priority = body.priority === undefined ? undefined : parsePriorityInput(body)
  return { ...memoInput(body), folder, ...(done === undefined ? {} : { done }), ...(priority ? { priority } : {}) }
}

/** 할 일 체크 — `{ done: true | false | null }` (null = 할 일 해제) */
export function parseDoneInput(raw: unknown) {
  const done = asBody(raw).done
  if (done !== null && typeof done !== 'boolean') bad('done: true, false, null 중 하나여야 합니다')
  return done
}

/** 할 일 중요도 — `{ priority: 'high' | 'medium' | 'low' }` */
export function parsePriorityInput(raw: unknown) {
  const value = asBody(raw).priority
  if (!isTodoPriority(value)) bad('priority: high, medium, low 중 하나여야 합니다')
  return value
}

export function parsePublicInput(raw: unknown) {
  const value = asBody(raw).public
  if (typeof value !== 'boolean') bad('public: true 또는 false 여야 합니다')
  return value
}

export function parseUpdateInput(raw: unknown): UpdateMemoInput {
  const body = asBody(raw)
  return { ...memoInput(body), baseVersion: str(body, 'baseVersion', 64) }
}

/** `{ folder }`, `{ parent, name }` 처럼 문자열 필드 몇 개짜리 본문 */
export function parseStrings<K extends string>(raw: unknown, keys: readonly K[]): Record<K, string> {
  const body = asBody(raw)
  const out = {} as Record<K, string>
  for (const key of keys) out[key] = str(body, key, 1000)
  return out
}

/** 순서 목록 — 문자열 배열, 상한까지, 중복은 앞의 것만 */
function orderKeys(body: Body, key: string) {
  const v = body[key]
  if (!isStringArray(v)) bad(`${key}: 문자열 배열이어야 합니다`)
  if (v.length > MAX_ORDER_ITEMS) bad(`${key}: ${MAX_ORDER_ITEMS}개를 넘습니다`)
  if (v.some((k) => !k || k.length > 1024)) bad(`${key}: 빈 값이나 너무 긴 값이 있습니다`)
  return [...new Set(v)]
}

/** `{ folder, folders?, memos? }` — 넘긴 목록만 바꾼다. 둘 다 없으면 거절 */
export function parseOrderInput(raw: unknown): { folder: string; patch: Partial<FolderOrder> } {
  const body = asBody(raw)
  const folder = str(body, 'folder', 1000)
  const patch: Partial<FolderOrder> = {}
  if (body.folders !== undefined) patch.folders = orderKeys(body, 'folders')
  if (body.memos !== undefined) patch.memos = orderKeys(body, 'memos')
  if (!patch.folders && !patch.memos) bad('folders 나 memos 중 하나는 있어야 합니다')
  return { folder, patch }
}

