/**
 * 서버 측 세션 무효화 에포크 (`<dataDir>/session-epoch`, 0600).
 *
 * nuxt-auth-utils 는 상태 없는 암호화 쿠키를 쓴다. 기기를 분실했거나 쿠키 유출이 의심될 때
 * 「모든 기기 로그아웃」을 누르면 에포크 값을 새로 발급해 이전 쿠키를 즉시 401 로 거부한다.
 *
 * 파일이 아직 없는 초기 배포 상태에서는 `null` 로 취급해 기존에 로그인된 기기(iOS·macOS 위젯 포함)가
 * 배포 직후 강제 로그아웃되지 않도록 호환성을 유지한다.
 */
import { randomBytes } from 'node:crypto'
import { chmod, mkdir, readFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { writeAtomic } from '../memo/fsx'

let cachedDir: string | null = null
let cachedEpoch: string | null | undefined

function resolveEpochPath(dataDir?: string): string {
  const dir = dataDir ?? (typeof useRuntimeConfig === 'function' ? String(useRuntimeConfig().dataDir ?? './data') : './data')
  return resolve(join(dir, 'session-epoch'))
}

export async function getSessionEpoch(dataDir?: string): Promise<string | null> {
  const path = resolveEpochPath(dataDir)
  if (cachedDir === path && cachedEpoch !== undefined) return cachedEpoch
  try {
    const raw = (await readFile(path, 'utf8')).trim()
    cachedDir = path
    cachedEpoch = raw || null
    return cachedEpoch
  } catch {
    cachedDir = path
    cachedEpoch = null
    return null
  }
}

export async function rotateSessionEpoch(dataDir?: string): Promise<string> {
  const path = resolveEpochPath(dataDir)
  await mkdir(dirname(path), { recursive: true })
  const next = randomBytes(16).toString('base64url')
  await writeAtomic(path, `${next}\n`)
  await chmod(path, 0o600)
  cachedDir = path
  cachedEpoch = next
  return next
}

export function isSessionEpochValid(sessionEpoch: unknown, currentEpoch: string | null): boolean {
  if (currentEpoch === null) return true
  return typeof sessionEpoch === 'string' && sessionEpoch === currentEpoch
}

export function resetSessionEpochCache() {
  cachedDir = null
  cachedEpoch = undefined
}
