/**
 * 앱 전역 키보드 단축키 런타임 제어 컴포저블.
 *
 * - 단일 `window` capture `keydown` 리스너를 `default.vue` 레이아웃에서 한 번만 마운트한다.
 * - 페이지·컴포넌트별 동작(빠른 검색, 사이드바 토글, 문서 내 찾기, 목차, 원문 편집)은
 *   `useShortcutHandlers` 로 등록하고 언마운트 시 자동 해제한다.
 */
import { screenScope } from '~/utils/last-screen'
import {
  detectShortcutPlatform,
  formatPrimaryShortcut,
  isDrawingTarget,
  isEditableTarget,
  matchAppShortcut,
  readModalContext,
  type ShortcutId,
  type ShortcutPlatform,
} from '~/utils/shortcuts'
import { consumePendingQuickSearch, requestPendingQuickSearch } from '~/utils/url-actions'

export type ShortcutHandler = (event: KeyboardEvent) => boolean | void | Promise<void>

const handlers = new Map<ShortcutId, ShortcutHandler>()
let mountedCount = 0

export function useAppShortcuts() {
  const { session } = useUserSession()
  const route = useRoute()
  const helpOpen = useState<boolean>('app-shortcuts-help-open', () => false)
  const quickSearchTrigger = useState<number>('app-quick-search-trigger', () => 0)
  const platform = computed<ShortcutPlatform>(() => detectShortcutPlatform())

  function openHelp() {
    helpOpen.value = true
  }

  function closeHelp() {
    helpOpen.value = false
  }

  function toggleHelp() {
    helpOpen.value = !helpOpen.value
  }

  /** URL 액션(`/?action=search`) 등 외부 경로에서 빠른 검색 모달을 연다. */
  function openQuickSearch() {
    requestPendingQuickSearch()
    quickSearchTrigger.value++
  }

  function consumeQuickSearch() {
    return consumePendingQuickSearch()
  }

  function formatHint(id: ShortcutId): string {
    return formatPrimaryShortcut(id, platform.value)
  }

  function register(id: ShortcutId, handler: ShortcutHandler) {
    handlers.set(id, handler)
    return () => {
      if (handlers.get(id) === handler) handlers.delete(id)
    }
  }

  function onKeydown(event: KeyboardEvent) {
    if (!screenScope(session.value)) return
    const inMemo = route.path.startsWith('/m/')
    const matched = matchAppShortcut(event, {
      platform: platform.value,
      inEditable: isEditableTarget(event.target),
      inDrawing: isDrawingTarget(event.target),
      modal: readModalContext(),
      inMemo,
    })
    if (!matched) return

    const { id } = matched.definition
    if (id === 'shortcuts-help') {
      event.preventDefault()
      event.stopImmediatePropagation()
      toggleHelp()
      return
    }
    if (id === 'go-todo') {
      event.preventDefault()
      event.stopImmediatePropagation()
      void navigateTo('/todo')
      return
    }
    if (id === 'go-calendar') {
      event.preventDefault()
      event.stopImmediatePropagation()
      void navigateTo('/calendar')
      return
    }

    const handler = handlers.get(id)
    if (!handler) return

    const result = handler(event)
    if (result === false) return

    // 매칭되어 실제 처리한 경우에만 브라우저 기본 동작(macOS Option 데드키 ˜, 에디터 링크 단축키 등)을 막는다.
    event.preventDefault()
    event.stopImmediatePropagation()
  }

  /** `default.vue` 레이아웃에서 한 번만 호출한다. */
  function mountGlobalListener() {
    onMounted(() => {
      mountedCount++
      if (mountedCount === 1) {
        window.addEventListener('keydown', onKeydown, { capture: true })
      }
    })
    onBeforeUnmount(() => {
      mountedCount = Math.max(0, mountedCount - 1)
      if (mountedCount === 0) {
        window.removeEventListener('keydown', onKeydown, { capture: true })
        helpOpen.value = false
      }
    })
  }

  return {
    platform,
    helpOpen,
    quickSearchTrigger,
    openHelp,
    closeHelp,
    toggleHelp,
    openQuickSearch,
    consumeQuickSearch,
    formatHint,
    register,
    mountGlobalListener,
  }
}

/** 컴포넌트 생명주기에 맞춰 단축키 핸들러 묶음을 등록·해제한다. */
export function useShortcutHandlers(map: Partial<Record<ShortcutId, ShortcutHandler>>) {
  const { register } = useAppShortcuts()
  const cleanups: (() => void)[] = []

  onMounted(() => {
    for (const [id, handler] of Object.entries(map) as [ShortcutId, ShortcutHandler | undefined][]) {
      if (handler) cleanups.push(register(id, handler))
    }
  })

  onBeforeUnmount(() => {
    for (const cleanup of cleanups) cleanup()
    cleanups.length = 0
  })
}
