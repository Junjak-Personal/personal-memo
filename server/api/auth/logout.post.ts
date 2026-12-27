import { securityLog } from '../../utils/client-info'

export default defineEventHandler(async (event) => {
  setResponseHeader(event, 'cache-control', 'no-store')
  await clearUserSession(event)
  deleteCookie(event, useRuntimeConfig().session.name ?? 'memo-session', { path: '/' })
  securityLog(event, 'auth.logout')
  return { ok: true }
})
