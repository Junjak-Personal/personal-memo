import {
  availableScreen,
  LAST_SCREEN_KEY,
  memoIdFromScreenPath,
  needsScreenTree,
  type PendingRestoredMemo,
  readScreen,
  screenPath,
  screenScope,
  shouldFallbackRestoredMemo,
} from '~/utils/last-screen'

export function useLastScreen() {
  const { session } = useUserSession()
  const { tree, ensure } = useMemoTree()
  const pendingRestored = useState<PendingRestoredMemo | null>('last-screen-restored-memo', () => null)

  function forget() {
    pendingRestored.value = null
    try { localStorage.removeItem(LAST_SCREEN_KEY) } catch { /* 저장소 차단은 기본 화면으로 */ }
  }

  function forgetIfUnchanged(scope: string, raw: string | null) {
    // 이전 검증을 기다리는 사이 새 로그인·새 화면이 기록한 주소는 지우지 않는다.
    if (screenScope(session.value) !== scope) return
    try { if (localStorage.getItem(LAST_SCREEN_KEY) === raw) forget() } catch { /* 저장소 차단은 기본 화면으로 */ }
  }

  async function available(path: string) {
    if (!needsScreenTree(path)) return true
    try { return availableScreen(path, await ensure()) } catch { return false }
  }

  async function restore() {
    const scope = screenScope(session.value)
    if (!scope) { forget(); return null }
    let raw: string | null
    let path: string | null
    try {
      raw = localStorage.getItem(LAST_SCREEN_KEY)
      path = readScreen(raw, scope)
    } catch { return null }
    if (!path) {
      forgetIfUnchanged(scope, raw)
      return null
    }
    const memoId = memoIdFromScreenPath(path)
    if (memoId) {
      // 트리가 이미 메모리에 있으면 추가 네트워크 대기 없이 즉시 검증한다.
      if (tree.value) {
        if (!availableScreen(path, tree.value)) {
          forgetIfUnchanged(scope, raw)
          return null
        }
        pendingRestored.value = null
        return path
      }
      // 콜드 스타트: /api/tree 완료를 기다리지 않고 /m/:id 로 즉시 진입해 /api/tree 와 /api/memos/:id 를 병렬 요청한다.
      // 삭제·부재(404) 또는 읽기 불가 메모는 MemoDocument 조회 결과에서 확인해 홈(/)으로 안전 복귀한다.
      pendingRestored.value = raw ? { memoId, path, raw, scope } : null
      return path
    }
    if (!(await available(path)) || screenScope(session.value) !== scope) {
      forgetIfUnchanged(scope, raw)
      return null
    }
    return path
  }

  function resolveRestoredMemo(memoId: string, result: { status: number | null; unreadable?: boolean }): boolean {
    const pending = pendingRestored.value
    if (!pending || pending.memoId !== memoId) return false
    pendingRestored.value = null
    if (!shouldFallbackRestoredMemo(result)) return false
    forgetIfUnchanged(pending.scope, pending.raw)
    return true
  }

  async function remember(fullPath: string, stillCurrent: () => boolean) {
    const scope = screenScope(session.value)
    const path = screenPath(fullPath)
    if (!scope) { forget(); return }
    if (!path || !(await available(path)) || !stillCurrent() || screenScope(session.value) !== scope) return
    try { localStorage.setItem(LAST_SCREEN_KEY, JSON.stringify({ version: 1, scope, path })) } catch { /* 저장소 차단 시 현재 화면은 유지 */ }
  }

  return { restore, resolveRestoredMemo, remember, forget }
}
