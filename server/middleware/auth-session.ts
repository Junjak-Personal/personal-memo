/**
 * nuxt-auth-utils의 로그아웃·세션 조회 계약을 유지하면서:
 * 1) DELETE 시 영속 쿠키를 명시적으로 만료시키고 로그아웃 감사 로그를 남긴다.
 * 2) GET 시 서버 측 session-epoch 가 회전된 만료 쿠키면 즉시 삭제하고 빈 세션을 반환한다.
 */
import { securityLog } from '../utils/client-info'
import { getSessionEpoch, isSessionEpochValid } from '../utils/session-epoch'

export default defineEventHandler(async (event) => {
  if (getRequestURL(event).pathname !== '/api/_auth/session') return

  if (event.method === 'DELETE') {
    setResponseHeader(event, 'cache-control', 'no-store')
    await clearUserSession(event)
    deleteCookie(event, useRuntimeConfig().session.name, { path: '/' })
    securityLog(event, 'auth.logout')
    return true
  }

  if (event.method === 'GET' && typeof getUserSession === 'function') {
    const currentEpoch = await getSessionEpoch()
    if (currentEpoch !== null) {
      const session = await getUserSession(event)
      if (session?.user && !isSessionEpochValid((session as { epoch?: unknown }).epoch, currentEpoch)) {
        setResponseHeader(event, 'cache-control', 'no-store')
        await clearUserSession(event)
        deleteCookie(event, useRuntimeConfig().session.name, { path: '/' })
        return {}
      }
    }
  }
})
