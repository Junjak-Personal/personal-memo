/**
 * 모든 기기 로그아웃 — 서버 측 session-epoch 를 회전시켜 기존에 발급된 모든 영속 세션 쿠키를 즉시 무효화한다.
 */
export default defineEventHandler(async (event) => {
  setResponseHeader(event, 'cache-control', 'no-store')
  await rotateSessionEpoch()
  await clearUserSession(event)
  deleteCookie(event, useRuntimeConfig().session.name ?? 'memo-session', { path: '/' })
  securityLog(event, 'auth.logout_all')
  return { ok: true }
})
