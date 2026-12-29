import { describe, expect, it } from 'vitest'
import {
  APP_SHORTCUTS,
  detectShortcutPlatform,
  formatComboText,
  formatComboTokens,
  formatPrimaryShortcut,
  groupedShortcuts,
  isComposingEvent,
  isDrawingTarget,
  isEditableTarget,
  matchAppShortcut,
  matchesKeyCombo,
  readModalContext,
  type ModalContext,
  type ShortcutEventLike,
} from './shortcuts'

function keyEvent(overrides: Partial<ShortcutEventLike> = {}): ShortcutEventLike {
  return {
    key: '',
    code: '',
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    isComposing: false,
    keyCode: 0,
    repeat: false,
    defaultPrevented: false,
    ...overrides,
  }
}

const NO_MODAL: ModalContext = { open: false, count: 0, activeModalIds: [] }

describe('단축키 레지스트리 무결성', () => {
  it('모든 단축키가 카테고리에 속하고 중복 ID 나 충돌 조합이 없다', () => {
    const ids = new Set(APP_SHORTCUTS.map((item) => item.id))
    expect(ids.size).toBe(APP_SHORTCUTS.length)

    const groupedCount = groupedShortcuts().reduce((sum, group) => sum + group.items.length, 0)
    expect(groupedCount).toBe(APP_SHORTCUTS.length)

    const signatures = new Set<string>()
    for (const def of APP_SHORTCUTS) {
      for (const combo of def.combos) {
        const sig = `${Boolean(combo.mod)}:${Boolean(combo.alt)}:${Boolean(combo.shift)}:${combo.code ?? combo.key}`
        expect(signatures.has(sig)).toBe(false)
        signatures.add(sig)
      }
    }
  })

  it.each([
    ['Mod+N (새 창)', { key: 'n', code: 'KeyN', metaKey: true }],
    ['Mod+W (탭 닫기)', { key: 'w', code: 'KeyW', metaKey: true }],
    ['Mod+T (새 탭)', { key: 't', code: 'KeyT', metaKey: true }],
    ['Mod+R (새로고침)', { key: 'r', code: 'KeyR', metaKey: true }],
    ['Mod+L (주소창)', { key: 'l', code: 'KeyL', metaKey: true }],
    ['Mod+B (굵게)', { key: 'b', code: 'KeyB', metaKey: true }],
    ['Mod+I (기울임)', { key: 'i', code: 'KeyI', metaKey: true }],
    ['Mod+U (밑줄)', { key: 'u', code: 'KeyU', metaKey: true }],
    ['Mod+Z (실행 취소)', { key: 'z', code: 'KeyZ', metaKey: true }],
    ['Mod+D (블록 복제)', { key: 'd', code: 'KeyD', metaKey: true }],
    ['Mod+Alt+C (코드 블록)', { key: 'c', code: 'KeyC', metaKey: true, altKey: true }],
  ])('브라우저 예약·에디터 서식 단축키 %s 는 가로채지 않는다', (_label, overrides) => {
    const matchedMac = matchAppShortcut(keyEvent(overrides), {
      platform: 'mac',
      inEditable: true,
      modal: NO_MODAL,
      inMemo: true,
    })
    expect(matchedMac).toBeNull()

    const winOverrides = { ...overrides, metaKey: false, ctrlKey: Boolean(overrides.metaKey) }
    const matchedWin = matchAppShortcut(keyEvent(winOverrides), {
      platform: 'other',
      inEditable: true,
      modal: NO_MODAL,
      inMemo: true,
    })
    expect(matchedWin).toBeNull()
  })
})

describe('플랫폼 판별과 단축키 라벨 포맷', () => {
  it('macOS/Apple 환경과 Windows/Linux 환경을 구분한다', () => {
    expect(detectShortcutPlatform({ platform: 'MacIntel' })).toBe('mac')
    expect(detectShortcutPlatform({ userAgentData: { platform: 'macOS' } })).toBe('mac')
    expect(detectShortcutPlatform({ userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)' })).toBe('mac')
    expect(detectShortcutPlatform({ platform: 'Win32' })).toBe('other')
    expect(detectShortcutPlatform({ userAgentData: { platform: 'Windows' } })).toBe('other')
    expect(detectShortcutPlatform({ platform: 'Linux x86_64' })).toBe('other')
  })

  it('macOS 와 Windows/Linux 에서 수정자 기호를 다르게 포맷한다', () => {
    expect(formatPrimaryShortcut('quick-search', 'mac')).toBe('⌘K')
    expect(formatPrimaryShortcut('quick-search', 'other')).toBe('Ctrl+K')
    expect(formatPrimaryShortcut('new-memo', 'mac')).toBe('⌥N')
    expect(formatPrimaryShortcut('new-memo', 'other')).toBe('Alt+N')
    expect(formatPrimaryShortcut('toggle-sidebar', 'mac')).toBe('⌘\\')
    expect(formatPrimaryShortcut('toggle-sidebar', 'other')).toBe('Ctrl+\\')
    expect(formatPrimaryShortcut('shortcuts-help', 'mac')).toBe('⌘/')
    expect(formatPrimaryShortcut('shortcuts-help', 'other')).toBe('Ctrl+/')

    const combo = { key: 'x', code: 'KeyX', mod: true, alt: true, shift: true, displayKey: 'X', allowInEditable: true }
    expect(formatComboTokens(combo, 'mac')).toEqual(['⌘', '⌥', '⇧', 'X'])
    expect(formatComboText(combo, 'mac')).toBe('⌘⌥⇧X')
    expect(formatComboTokens(combo, 'other')).toEqual(['Ctrl', 'Alt', 'Shift', 'X'])
    expect(formatComboText(combo, 'other')).toBe('Ctrl+Alt+Shift+X')
  })
})

describe('키 매칭 (macOS Option 데드키 · 한글 레이아웃 · AltGr)', () => {
  it('macOS Option+N 데드키(key=Dead) 와 한글 레이아웃(key=ㅜ)을 event.code 로 안정적으로 매칭한다', () => {
    const deadKeyEvent = keyEvent({ key: 'Dead', code: 'KeyN', altKey: true })
    expect(
      matchAppShortcut(deadKeyEvent, { platform: 'mac', inEditable: true, modal: NO_MODAL })?.definition.id,
    ).toBe('new-memo')

    const koreanEvent = keyEvent({ key: 'ㅜ', code: 'KeyN', altKey: true })
    expect(
      matchAppShortcut(koreanEvent, { platform: 'mac', inEditable: true, modal: NO_MODAL })?.definition.id,
    ).toBe('new-memo')
  })

  it('macOS Option+T/C/O/M 특수 문자(†, ç, ø, µ)도 event.code 로 매칭한다', () => {
    expect(matchAppShortcut(keyEvent({ key: '†', code: 'KeyT', altKey: true }), { platform: 'mac', inEditable: true, modal: NO_MODAL })?.definition.id).toBe('go-todo')
    expect(matchAppShortcut(keyEvent({ key: 'ç', code: 'KeyC', altKey: true }), { platform: 'mac', inEditable: true, modal: NO_MODAL })?.definition.id).toBe('go-calendar')
    expect(matchAppShortcut(keyEvent({ key: 'ø', code: 'KeyO', altKey: true }), { platform: 'mac', inEditable: true, modal: NO_MODAL, inMemo: true })?.definition.id).toBe('toggle-outline')
    expect(matchAppShortcut(keyEvent({ key: 'µ', code: 'KeyM', altKey: true }), { platform: 'mac', inEditable: true, modal: NO_MODAL, inMemo: true })?.definition.id).toBe('toggle-source')
  })

  it('Windows/Linux AltGr(ctrlKey + altKey) 은 Alt 단축키로 오인하지 않는다', () => {
    const altGr = keyEvent({ key: 'ñ', code: 'KeyN', ctrlKey: true, altKey: true })
    expect(matchAppShortcut(altGr, { platform: 'other', inEditable: true, modal: NO_MODAL })).toBeNull()
  })

  it('플랫폼별 Mod 키(macOS=Meta, Windows/Linux=Ctrl)를 엄격히 구분한다', () => {
    const metaK = keyEvent({ key: 'k', code: 'KeyK', metaKey: true })
    const ctrlK = keyEvent({ key: 'k', code: 'KeyK', ctrlKey: true })

    expect(matchAppShortcut(metaK, { platform: 'mac', inEditable: true, modal: NO_MODAL })?.definition.id).toBe('quick-search')
    expect(matchAppShortcut(ctrlK, { platform: 'mac', inEditable: true, modal: NO_MODAL })).toBeNull()
    expect(matchAppShortcut(ctrlK, { platform: 'other', inEditable: true, modal: NO_MODAL })?.definition.id).toBe('quick-search')
    expect(matchAppShortcut(metaK, { platform: 'other', inEditable: true, modal: NO_MODAL })).toBeNull()
  })

  it('event.code 가 없는 합성 키 이벤트는 논리 key 로 폴백 매칭한다', () => {
    const synthetic = keyEvent({ key: '\\', code: '', metaKey: true })
    expect(matchAppShortcut(synthetic, { platform: 'mac', inEditable: true, modal: NO_MODAL })?.definition.id).toBe('toggle-sidebar')
  })

  it('Shift+/ 로 입력되는 ? 와 Mod+/ 를 구분해 도움말에 연결한다', () => {
    const question = keyEvent({ key: '?', code: 'Slash', shiftKey: true })
    expect(matchAppShortcut(question, { platform: 'mac', inEditable: false, modal: NO_MODAL })?.definition.id).toBe('shortcuts-help')

    const cmdSlash = keyEvent({ key: '/', code: 'Slash', metaKey: true })
    expect(matchAppShortcut(cmdSlash, { platform: 'mac', inEditable: true, modal: NO_MODAL })?.definition.id).toBe('shortcuts-help')
  })

  it('repeat 또는 defaultPrevented 이벤트는 무시한다', () => {
    const combo = { key: 'k', code: 'KeyK', mod: true, displayKey: 'K', allowInEditable: true }
    expect(matchesKeyCombo(keyEvent({ key: 'k', code: 'KeyK', metaKey: true, repeat: true }), combo, 'mac')).toBe(false)
    expect(matchesKeyCombo(keyEvent({ key: 'k', code: 'KeyK', metaKey: true, defaultPrevented: true }), combo, 'mac')).toBe(false)
  })
})

describe('한글 IME 조합 차단', () => {
  it('isComposing, keyCode=229, key=Process 모두 차단한다', () => {
    expect(isComposingEvent({ isComposing: true, key: 'k', keyCode: 75 })).toBe(true)
    expect(isComposingEvent({ isComposing: false, key: 'ㅏ', keyCode: 229 })).toBe(true)
    expect(isComposingEvent({ isComposing: false, key: 'Process', keyCode: 0 })).toBe(true)
    expect(isComposingEvent({ isComposing: false, key: 'k', keyCode: 75 })).toBe(false)

    expect(matchAppShortcut(keyEvent({ key: 'Dead', code: 'KeyN', altKey: true, isComposing: true }), { platform: 'mac', inEditable: true, modal: NO_MODAL })).toBeNull()
    expect(matchAppShortcut(keyEvent({ key: 'k', code: 'KeyK', metaKey: true, keyCode: 229 }), { platform: 'mac', inEditable: true, modal: NO_MODAL })).toBeNull()
    expect(matchAppShortcut(keyEvent({ key: 'Process', code: 'KeyN', altKey: true }), { platform: 'mac', inEditable: true, modal: NO_MODAL })).toBeNull()
  })
})

describe('편집 요소 및 그림 블록 가드', () => {
  it('input, textarea, select, contenteditable, ProseMirror 내부를 편집 영역으로 판별한다', () => {
    const makeEl = (props: { tagName?: string; isContentEditable?: boolean; ce?: string | null; matches?: string[] }) => ({
      tagName: props.tagName ?? 'DIV',
      isContentEditable: props.isContentEditable ?? false,
      getAttribute: (name: string) => (name === 'contenteditable' ? (props.ce ?? null) : null),
      closest: (selector: string) => (props.matches?.some((m) => selector.includes(m)) ? {} : null),
    }) as unknown as EventTarget

    expect(isEditableTarget(makeEl({ tagName: 'INPUT' }))).toBe(true)
    expect(isEditableTarget(makeEl({ tagName: 'TEXTAREA' }))).toBe(true)
    expect(isEditableTarget(makeEl({ tagName: 'SELECT' }))).toBe(true)
    expect(isEditableTarget(makeEl({ isContentEditable: true }))).toBe(true)
    expect(isEditableTarget(makeEl({ ce: 'true' }))).toBe(true)
    expect(isEditableTarget(makeEl({ matches: ['.ProseMirror'] }))).toBe(true)
    expect(isEditableTarget(makeEl({ tagName: 'BUTTON' }))).toBe(false)
    expect(isEditableTarget(null)).toBe(false)

    // 텍스트 노드의 parentElement 도 판별한다
    const textNode = { parentElement: { tagName: 'TEXTAREA' } } as unknown as EventTarget
    expect(isEditableTarget(textNode)).toBe(true)

    expect(isDrawingTarget(makeEl({ matches: ['[data-memo-drawing-controls]'] }))).toBe(true)
    expect(isDrawingTarget(makeEl({ tagName: 'DIV' }))).toBe(false)
  })

  it('단일 키(N, ?)는 편집 영역·그림 블록에서 차단되고 밖에서는 동작한다', () => {
    const plainN = keyEvent({ key: 'n', code: 'KeyN' })
    const plainQuestion = keyEvent({ key: '?', shiftKey: true })

    expect(matchAppShortcut(plainN, { platform: 'mac', inEditable: true, modal: NO_MODAL })).toBeNull()
    expect(matchAppShortcut(plainQuestion, { platform: 'mac', inEditable: true, modal: NO_MODAL })).toBeNull()
    expect(matchAppShortcut(plainN, { platform: 'mac', inEditable: false, inDrawing: true, modal: NO_MODAL })).toBeNull()
    expect(matchAppShortcut(plainQuestion, { platform: 'mac', inEditable: false, inDrawing: true, modal: NO_MODAL })).toBeNull()

    expect(matchAppShortcut(plainN, { platform: 'mac', inEditable: false, modal: NO_MODAL })?.definition.id).toBe('new-memo')
    expect(matchAppShortcut(plainQuestion, { platform: 'mac', inEditable: false, modal: NO_MODAL })?.definition.id).toBe('shortcuts-help')
  })

  it('메모 전용 단축키(Mod+F, Alt+O, Alt+M)는 메모 화면에서만 동작한다', () => {
    const modF = keyEvent({ key: 'f', code: 'KeyF', metaKey: true })
    const altO = keyEvent({ key: 'ø', code: 'KeyO', altKey: true })
    const altM = keyEvent({ key: 'µ', code: 'KeyM', altKey: true })

    expect(matchAppShortcut(modF, { platform: 'mac', inEditable: true, modal: NO_MODAL, inMemo: false })).toBeNull()
    expect(matchAppShortcut(altO, { platform: 'mac', inEditable: true, modal: NO_MODAL, inMemo: false })).toBeNull()
    expect(matchAppShortcut(altM, { platform: 'mac', inEditable: true, modal: NO_MODAL, inMemo: false })).toBeNull()

    expect(matchAppShortcut(modF, { platform: 'mac', inEditable: true, modal: NO_MODAL, inMemo: true })?.definition.id).toBe('find-in-memo')
    expect(matchAppShortcut(altO, { platform: 'mac', inEditable: true, modal: NO_MODAL, inMemo: true })?.definition.id).toBe('toggle-outline')
    expect(matchAppShortcut(altM, { platform: 'mac', inEditable: true, modal: NO_MODAL, inMemo: true })?.definition.id).toBe('toggle-source')
  })
})

describe('모달 스코프 가드', () => {
  it('일반 모달이 열려 있으면 모든 앱 단축키를 차단한다', () => {
    const genericModal: ModalContext = { open: true, count: 1, activeModalIds: [] }
    expect(matchAppShortcut(keyEvent({ key: 'n', code: 'KeyN' }), { platform: 'mac', inEditable: false, modal: genericModal })).toBeNull()
    expect(matchAppShortcut(keyEvent({ key: 'Dead', code: 'KeyN', altKey: true }), { platform: 'mac', inEditable: false, modal: genericModal })).toBeNull()
    expect(matchAppShortcut(keyEvent({ key: 'k', code: 'KeyK', metaKey: true }), { platform: 'mac', inEditable: false, modal: genericModal })).toBeNull()
    expect(matchAppShortcut(keyEvent({ key: '/', code: 'Slash', metaKey: true }), { platform: 'mac', inEditable: false, modal: genericModal })).toBeNull()
    expect(matchAppShortcut(keyEvent({ key: '\\', code: 'Backslash', metaKey: true }), { platform: 'mac', inEditable: false, modal: genericModal })).toBeNull()
  })

  it('자체 토글 모달(quick-search, shortcuts-help, toggle-source)은 자기 단축키만 허용한다', () => {
    const quickModal: ModalContext = { open: true, count: 1, activeModalIds: ['quick-search'] }
    expect(matchAppShortcut(keyEvent({ key: 'k', code: 'KeyK', metaKey: true }), { platform: 'mac', inEditable: true, modal: quickModal })?.definition.id).toBe('quick-search')
    expect(matchAppShortcut(keyEvent({ key: '/', code: 'Slash', metaKey: true }), { platform: 'mac', inEditable: true, modal: quickModal })).toBeNull()

    const helpModal: ModalContext = { open: true, count: 1, activeModalIds: ['shortcuts-help'] }
    expect(matchAppShortcut(keyEvent({ key: '/', code: 'Slash', metaKey: true }), { platform: 'mac', inEditable: false, modal: helpModal })?.definition.id).toBe('shortcuts-help')
    expect(matchAppShortcut(keyEvent({ key: 'k', code: 'KeyK', metaKey: true }), { platform: 'mac', inEditable: false, modal: helpModal })).toBeNull()

    const sourceModal: ModalContext = { open: true, count: 1, activeModalIds: ['toggle-source'] }
    expect(matchAppShortcut(keyEvent({ key: 'µ', code: 'KeyM', altKey: true }), { platform: 'mac', inEditable: true, modal: sourceModal, inMemo: true })?.definition.id).toBe('toggle-source')
    expect(matchAppShortcut(keyEvent({ key: 'Dead', code: 'KeyN', altKey: true }), { platform: 'mac', inEditable: true, modal: sourceModal, inMemo: true })).toBeNull()

    // 중첩 모달이 열리면 자체 토글도 차단한다
    const stackedModal: ModalContext = { open: true, count: 2, activeModalIds: ['quick-search'] }
    expect(matchAppShortcut(keyEvent({ key: 'k', code: 'KeyK', metaKey: true }), { platform: 'mac', inEditable: true, modal: stackedModal })).toBeNull()
  })

  it('readModalContext 가 열린 다이얼로그와 data-shortcut-modal 속성을 읽어낸다', () => {
    const emptyRoot = { querySelectorAll: () => [] }
    expect(readModalContext(emptyRoot)).toEqual(NO_MODAL)

    const mockRoot = {
      querySelectorAll: () => [
        {
          getAttribute: () => null,
          querySelector: () => ({ getAttribute: () => 'shortcuts-help' }),
        },
      ],
    }
    expect(readModalContext(mockRoot)).toEqual({ open: true, count: 1, activeModalIds: ['shortcuts-help'] })
  })
})
