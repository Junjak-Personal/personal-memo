import { getClientIp, getClientMeta, markLoginIpSeen, securityLog, sendSecurityAlert } from '../../utils/client-info'
import { assertLoginAllowed, recordLoginFailure, recordLoginSuccess } from '../../utils/login-guard'
import { getSessionEpoch } from '../../utils/session-epoch'

export default defineEventHandler(async (event) => {
  const ip = getClientIp(event)
  try {
    assertLoginAllowed(ip)
  } catch (error) {
    const meta = getClientMeta(event)
    securityLog(event, 'auth.login.locked')
    sendSecurityAlert('warn', 'Memo login locked (429)', { ip: meta.ip, ray: meta.ray, ua: meta.ua }, {
      cooldownKey: `login-lock:${meta.ip}`,
      cooldownMs: 5 * 60 * 1000,
    })
    throw error
  }

  const { adminPasswordHash } = useRuntimeConfig()
  if (!adminPasswordHash) {
    throw createError({ statusCode: 500, statusMessage: 'no_password', message: 'ADMIN_PASSWORD_HASH 가 설정되지 않았습니다' })
  }

  const body = await readBody<{ password?: unknown }>(event)
  const password = typeof body?.password === 'string' ? body.password : ''
  if (!password) {
    throw createError({ statusCode: 400, statusMessage: 'bad_request', message: '비밀번호를 입력하세요', data: { message: '비밀번호를 입력하세요' } })
  }

  if (!(await verifyPassword(adminPasswordHash, password))) {
    const state = recordLoginFailure(ip)
    const meta = getClientMeta(event)
    securityLog(event, 'auth.login.fail', { failures: state.failures, locked: state.locked, scope: state.scope })
    if (state.locked) {
      sendSecurityAlert('warn', `Memo login locked (${state.scope ?? 'ip'})`, {
        ip: meta.ip,
        failures: state.failures,
        retryAfterSec: state.retryAfterSec,
        ray: meta.ray,
        ua: meta.ua,
      }, {
        cooldownKey: `login-lock:${meta.ip}`,
        cooldownMs: 5 * 60 * 1000,
      })
    }
    // 무차별 대입 속도를 늦춘다. 타이밍 안전 비교는 @adonisjs/hash 가 한다
    await new Promise((r) => setTimeout(r, 400))
    throw createError({ statusCode: 401, statusMessage: 'wrong_password', message: '비밀번호가 맞지 않습니다', data: { message: '비밀번호가 맞지 않습니다' } })
  }

  recordLoginSuccess(ip)
  const epoch = await getSessionEpoch()
  await setUserSession(event, {
    user: { owner: true },
    loggedInAt: Date.now(),
    ...(epoch ? { epoch } : {}),
  })

  const meta = getClientMeta(event)
  const isNewIp = markLoginIpSeen(meta.ip)
  securityLog(event, 'auth.login.ok', { newIp: isNewIp })
  if (isNewIp) {
    sendSecurityAlert('info', 'Memo login from new IP', { ip: meta.ip, ray: meta.ray, ua: meta.ua }, {
      cooldownKey: `login-new-ip:${meta.ip}`,
      cooldownMs: 5 * 60 * 1000,
    })
  }
  return { ok: true }
})
