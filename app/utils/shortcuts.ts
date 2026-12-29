/**
 * 앱 전역 키보드 단축키 단일 원천(Single Source of Truth)과 매칭·가드 순수 함수.
 *
 * - 브라우저·OS 예약 단축키(Mod+N/W/T/R/L)와 리치 텍스트 서식(Mod+B/I/U/Z)은 절대 가로채지 않는다.
 * - 한글 IME 조합 중(isComposing / keyCode 229 / key === 'Process')에는 어떤 단축키도 실행하지 않는다.
 * - macOS Option 데드키(⌥N → ˜ 등)와 한/영 레이아웃 차이를 안전하게 처리하기 위해 물리 키(event.code)를 우선 매칭한다.
 */

export type ShortcutPlatform = 'mac' | 'other'

export type ShortcutCategory = 'navigation' | 'editor' | 'help'

export type ShortcutId =
  | 'new-memo'
  | 'quick-search'
  | 'toggle-sidebar'
  | 'go-todo'
  | 'go-calendar'
  | 'find-in-memo'
  | 'toggle-outline'
  | 'toggle-source'
  | 'shortcuts-help'

export interface KeyCombo {
  /** event.code 가 없거나 문자 자체(`?`)로 매칭할 때 사용하는 논리 키 */
  key: string
  /** 물리 키 코드 (macOS Option 데드키·한글 레이아웃 대응). 문자 기반 매칭(`?`)은 생략한다. */
  code?: string
  /** macOS 는 ⌘(Meta), Windows/Linux 는 Ctrl */
  mod?: boolean
  alt?: boolean
  shift?: boolean
  /** 도움말 키캡에 표시할 키 라벨 */
  displayKey: string
  /** 입력칸·에디터 내부에서도 실행할지 여부 */
  allowInEditable: boolean
}

export type ShortcutModalScope = 'none' | 'self'

export interface ShortcutDefinition {
  id: ShortcutId
  category: ShortcutCategory
  label: string
  combos: readonly [KeyCombo, ...KeyCombo[]]
  modalScope: ShortcutModalScope
  memoOnly?: boolean
}

export interface ShortcutCategoryGroup {
  id: ShortcutCategory
  label: string
  items: readonly ShortcutDefinition[]
}

export interface ShortcutEventLike {
  key: string
  code?: string
  metaKey: boolean
  ctrlKey: boolean
  altKey: boolean
  shiftKey: boolean
  isComposing: boolean
  keyCode?: number
  repeat?: boolean
  defaultPrevented?: boolean
  target?: EventTarget | null
}

export interface ModalContext {
  open: boolean
  count: number
  activeModalIds: readonly string[]
}

export interface MatchShortcutOptions {
  platform: ShortcutPlatform
  inEditable: boolean
  inDrawing?: boolean
  modal: ModalContext
  /** true 면 memoOnly 단축키도 매칭 대상에 포함한다 */
  inMemo?: boolean
}

export interface MatchedShortcut {
  definition: ShortcutDefinition
  combo: KeyCombo
}

export const SHORTCUT_CATEGORIES: readonly { id: ShortcutCategory; label: string }[] = [
  { id: 'navigation', label: '탐색·생성' },
  { id: 'editor', label: '편집·보기' },
  { id: 'help', label: '도움말' },
]

export const APP_SHORTCUTS: readonly ShortcutDefinition[] = [
  {
    id: 'new-memo',
    category: 'navigation',
    label: '새 메모',
    combos: [
      { key: 'n', code: 'KeyN', alt: true, displayKey: 'N', allowInEditable: true },
      { key: 'n', code: 'KeyN', displayKey: 'N', allowInEditable: false },
    ],
    modalScope: 'none',
  },
  {
    id: 'quick-search',
    category: 'navigation',
    label: '빠른 검색 · 메모 이동',
    combos: [
      { key: 'k', code: 'KeyK', mod: true, displayKey: 'K', allowInEditable: true },
    ],
    modalScope: 'self',
  },
  {
    id: 'toggle-sidebar',
    category: 'navigation',
    label: '사이드바 토글',
    combos: [
      { key: '\\', code: 'Backslash', mod: true, displayKey: '\\', allowInEditable: true },
    ],
    modalScope: 'none',
  },
  {
    id: 'go-todo',
    category: 'navigation',
    label: '할 일 이동',
    combos: [
      { key: 't', code: 'KeyT', alt: true, displayKey: 'T', allowInEditable: true },
    ],
    modalScope: 'none',
  },
  {
    id: 'go-calendar',
    category: 'navigation',
    label: '캘린더 이동',
    combos: [
      { key: 'c', code: 'KeyC', alt: true, displayKey: 'C', allowInEditable: true },
    ],
    modalScope: 'none',
  },
  {
    id: 'find-in-memo',
    category: 'editor',
    label: '문서 내 찾기',
    combos: [
      { key: 'f', code: 'KeyF', mod: true, displayKey: 'F', allowInEditable: true },
    ],
    modalScope: 'none',
    memoOnly: true,
  },
  {
    id: 'toggle-outline',
    category: 'editor',
    label: '목차 토글',
    combos: [
      { key: 'o', code: 'KeyO', alt: true, displayKey: 'O', allowInEditable: true },
    ],
    modalScope: 'none',
    memoOnly: true,
  },
  {
    id: 'toggle-source',
    category: 'editor',
    label: 'Markdown 원문 편집',
    combos: [
      { key: 'm', code: 'KeyM', alt: true, displayKey: 'M', allowInEditable: true },
    ],
    modalScope: 'self',
    memoOnly: true,
  },
  {
    id: 'shortcuts-help',
    category: 'help',
    label: '단축키 도움말',
    combos: [
      { key: '/', code: 'Slash', mod: true, displayKey: '/', allowInEditable: true },
      { key: '?', displayKey: '?', allowInEditable: false },
    ],
    modalScope: 'self',
  },
]

const SHORTCUT_BY_ID = new Map<ShortcutId, ShortcutDefinition>(
  APP_SHORTCUTS.map((def) => [def.id, def]),
)

export function getShortcutDefinition(id: ShortcutId): ShortcutDefinition {
  const def = SHORTCUT_BY_ID.get(id)
  if (!def) throw new Error(`Unknown shortcut id: ${id}`)
  return def
}

export function groupedShortcuts(): readonly ShortcutCategoryGroup[] {
  return SHORTCUT_CATEGORIES.map((category) => ({
    ...category,
    items: APP_SHORTCUTS.filter((item) => item.category === category.id),
  }))
}

interface NavigatorPlatformLike {
  platform?: string
  userAgent?: string
  userAgentData?: { platform?: string }
}

/** 현재 실행 환경이 macOS/Apple 플랫폼인지 판정한다. */
export function detectShortcutPlatform(nav?: NavigatorPlatformLike | null): ShortcutPlatform {
  const source = nav ?? (typeof navigator !== 'undefined' ? (navigator as NavigatorPlatformLike) : null)
  if (!source) return 'other'
  const raw = source.userAgentData?.platform || source.platform || source.userAgent || ''
  return /mac|iphone|ipad|ipod/i.test(raw) ? 'mac' : 'other'
}

/** 한글 IME 조합 중 이벤트를 차단한다. */
export function isComposingEvent(event: Pick<ShortcutEventLike, 'isComposing' | 'key' | 'keyCode'>): boolean {
  return event.isComposing === true || event.keyCode === 229 || event.key === 'Process'
}

const EDITABLE_SELECTOR = 'input, textarea, select, [contenteditable="true"], [contenteditable=""], [contenteditable="plaintext-only"], .ProseMirror, [role="textbox"], [role="combobox"], [role="searchbox"]'
const DRAWING_SELECTOR = '[data-memo-drawing-controls], .excalidraw'
const OPEN_MODAL_SELECTOR = '[role="dialog"][data-state="open"], [aria-modal="true"]:not([data-state="closed"]), dialog[open]'

interface ElementLike {
  tagName?: string
  isContentEditable?: boolean
  getAttribute?: (name: string) => string | null
  closest?: (selector: string) => ElementLike | null
  parentElement?: ElementLike | null
}

function asElementLike(target: EventTarget | null | undefined): ElementLike | null {
  if (!target || typeof target !== 'object') return null
  const candidate = target as ElementLike
  if (typeof candidate.closest === 'function' || typeof candidate.tagName === 'string') return candidate
  if (candidate.parentElement) return candidate.parentElement
  return null
}

/** 포커스가 입력칸·ProseMirror 에디터·편집 가능 영역 내부인지 판정한다. */
export function isEditableTarget(target: EventTarget | null | undefined): boolean {
  const el = asElementLike(target)
  if (!el) return false
  if (el.isContentEditable === true) return true
  const tag = el.tagName?.toUpperCase()
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true
  const ce = el.getAttribute?.('contenteditable')
  if (ce === '' || ce === 'true' || ce === 'plaintext-only') return true
  return typeof el.closest === 'function' && el.closest(EDITABLE_SELECTOR) !== null
}

/** 포커스가 Excalidraw 그림 블록 내부인지 판정한다 (단일 키 충돌 방지). */
export function isDrawingTarget(target: EventTarget | null | undefined): boolean {
  const el = asElementLike(target)
  if (!el) return false
  return typeof el.closest === 'function' && el.closest(DRAWING_SELECTOR) !== null
}

interface QueryRootLike {
  querySelectorAll: (selector: string) => Iterable<ElementLike & { querySelector?: (selector: string) => ElementLike | null }>
}

/** 현재 열려 있는 모달·다이얼로그 상태와 자체 토글 가능한 모달 식별자를 읽는다. */
export function readModalContext(root?: QueryRootLike | null): ModalContext {
  const doc = root ?? (typeof document !== 'undefined' ? document : null)
  if (!doc) return { open: false, count: 0, activeModalIds: [] }
  const dialogs = [...doc.querySelectorAll(OPEN_MODAL_SELECTOR)]
  if (!dialogs.length) return { open: false, count: 0, activeModalIds: [] }
  const activeModalIds: string[] = []
  for (const dialog of dialogs) {
    const direct = dialog.getAttribute?.('data-shortcut-modal')
    if (direct) {
      activeModalIds.push(direct)
      continue
    }
    const nested = dialog.querySelector?.('[data-shortcut-modal]')?.getAttribute?.('data-shortcut-modal')
    if (nested) activeModalIds.push(nested)
  }
  return { open: true, count: dialogs.length, activeModalIds }
}

/** 키 조합 하나가 이벤트와 일치하는지 검사한다. */
export function matchesKeyCombo(event: ShortcutEventLike, combo: KeyCombo, platform: ShortcutPlatform): boolean {
  if (event.defaultPrevented || event.repeat || isComposingEvent(event)) return false

  const wantMod = combo.mod === true
  const wantAlt = combo.alt === true
  const wantShift = combo.shift === true

  if (wantMod) {
    const hasMod = platform === 'mac' ? (event.metaKey && !event.ctrlKey) : (event.ctrlKey && !event.metaKey)
    if (!hasMod) return false
  } else if (event.metaKey || event.ctrlKey) {
    // AltGr(Windows/Linux ctrlKey+altKey) 및 브라우저 Mod 단축키를 절대 가로채지 않는다.
    return false
  }

  if (event.altKey !== wantAlt) return false

  // `?` 처럼 문자 자체로 매칭하는 경우 키보드 레이아웃에 따라 Shift 가 함께 눌리므로 Shift 일치를 강제하지 않는다.
  const charOnlyMatch = combo.code === undefined && !wantMod && !wantAlt && !wantShift
  if (!charOnlyMatch && event.shiftKey !== wantShift) return false

  if (combo.code) {
    if (event.code) return event.code === combo.code
    // 합성 이벤트 등 event.code 가 비어 있을 때만 논리 키로 폴백한다.
    return event.key.toLowerCase() === combo.key.toLowerCase()
  }

  return event.key === combo.key
}

/** 모달 스코프 규칙에 따라 해당 단축키를 지금 실행해도 되는지 판정한다. */
export function isAllowedInModal(definition: ShortcutDefinition, modal: ModalContext): boolean {
  if (!modal.open) return true
  if (definition.modalScope === 'none') return false
  return modal.count === 1 && modal.activeModalIds.includes(definition.id)
}

/** 이벤트에 해당하는 단축키 정의를 찾는다. 조건(IME·입력칸·모달·그림·메모 스코프)을 만족하지 않으면 null. */
export function matchAppShortcut(event: ShortcutEventLike, options: MatchShortcutOptions): MatchedShortcut | null {
  if (event.defaultPrevented || event.repeat || isComposingEvent(event)) return null

  for (const definition of APP_SHORTCUTS) {
    if (definition.memoOnly && !options.inMemo) continue
    if (!isAllowedInModal(definition, options.modal)) continue

    for (const combo of definition.combos) {
      if (!combo.allowInEditable && (options.inEditable || options.inDrawing)) continue
      if (matchesKeyCombo(event, combo, options.platform)) {
        return { definition, combo }
      }
    }
  }
  return null
}

/** 키캡 배열로 포맷한다 (macOS: ['⌘', 'K'], Windows/Linux: ['Ctrl', 'K']). */
export function formatComboTokens(combo: KeyCombo, platform: ShortcutPlatform): string[] {
  const tokens: string[] = []
  if (combo.mod) tokens.push(platform === 'mac' ? '⌘' : 'Ctrl')
  if (combo.alt) tokens.push(platform === 'mac' ? '⌥' : 'Alt')
  if (combo.shift) tokens.push(platform === 'mac' ? '⇧' : 'Shift')
  tokens.push(combo.displayKey)
  return tokens
}

/** 툴팁·라벨용 문자열로 포맷한다 (macOS: '⌘K', Windows/Linux: 'Ctrl+K'). */
export function formatComboText(combo: KeyCombo, platform: ShortcutPlatform): string {
  const tokens = formatComboTokens(combo, platform)
  return platform === 'mac' ? tokens.join('') : tokens.join('+')
}

/** 단축키 ID 의 대표 조합을 현재 플랫폼 표기 문자열로 반환한다. */
export function formatPrimaryShortcut(id: ShortcutId, platform: ShortcutPlatform): string {
  return formatComboText(getShortcutDefinition(id).combos[0], platform)
}
