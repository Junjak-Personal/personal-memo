/**
 * 공개 체험(stage/demo) 안전 가드 — `MEMO_DEMO_MODE=true` (또는 `NUXT_DEMO_MODE=true`)일 때
 * 파일 업로드·외부 공개(/ext)·MCP·OAuth 를 차단해 공용 디스크·도메인 남용을 막는다.
 */
export function isDemoMode(): boolean {
  if (process.env.MEMO_DEMO_MODE === 'true' || process.env.NUXT_DEMO_MODE === 'true') return true
  try {
    if (typeof useRuntimeConfig === 'function') {
      const cfg = useRuntimeConfig() as { demoMode?: unknown }
      if (cfg?.demoMode === true || cfg?.demoMode === 'true') return true
    }
  } catch {
    // 단위 테스트에서 runtimeConfig 없음
  }
  return false
}

export function assertNotDemoMode(feature: string) {
  if (!isDemoMode()) return
  throw createError({
    statusCode: 403,
    statusMessage: 'demo_mode_restricted',
    message: `체험 환경에서는 ${feature} 기능을 사용할 수 없습니다`,
    data: { code: 'demo_mode_restricted', message: `체험 환경에서는 ${feature} 기능을 사용할 수 없습니다` },
  })
}
