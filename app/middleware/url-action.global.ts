/**
 * 외부 런처(BTT·Raycast·macOS 단축어·PWA shortcuts)용 `/?action=...` 딥링크 라우팅.
 *
 * `auth.global.ts` → `last-screen.global.ts` 다음에 실행된다(알파벳 순).
 * 미로그인 상태면 `auth.global.ts` 가 `/login?next=/?action=...` 로 보낸 뒤 로그인 완료 후 여기로 복귀한다.
 */
import { parseUrlAction, stripActionQuery } from '~/utils/url-actions'

export default defineNuxtRouteMiddleware((to) => {
  if (to.path !== '/') return
  if (!useUserSession().loggedIn.value) return

  const action = parseUrlAction(to.path, to.query)
  if (!action) return

  if (action.kind === 'new') {
    const query: Record<string, string> = {}
    if (action.folder) query.folder = action.folder
    if (action.title) query.title = action.title
    if (action.content) query.content = action.content
    return navigateTo({ path: '/new', query }, { replace: true })
  }

  if (action.kind === 'todos') {
    return navigateTo('/todo', { replace: true })
  }

  if (action.kind === 'calendar') {
    return navigateTo('/calendar', { replace: true })
  }

  if (action.kind === 'search') {
    useAppShortcuts().openQuickSearch()
    return navigateTo({ path: '/', query: stripActionQuery(to.query) }, { replace: true })
  }
})
