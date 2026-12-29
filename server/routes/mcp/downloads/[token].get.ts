/**
 * MCP 이미지 내려받기 — create_image_download 가 준 1회용 링크(`curl -sS -o <파일> '<링크>'`).
 * 로그인 쿠키·외부 공개 없이 링크 자체가 권한이다: 메모·이미지 한 건·10분·성공 한 번,
 * 발급한 OAuth 연결이 끊기면 즉시 무효화된다.
 */
import { createReadStream } from 'node:fs'
import { MemoError } from '../../../memo/errors'
import { downloadNameOf } from '../../../memo/images'
import { securityLog } from '../../../utils/client-info'
import { assertNotDemoMode } from '../../../utils/demo-mode'

const GONE = '내려받기 링크가 없거나 만료됐습니다 — create_image_download 로 새 링크를 받으세요'

function inlineDisposition(name: string) {
  const fallback = name.replace(/[^a-zA-Z0-9._ -]/g, '_')
  const utf8 = encodeURIComponent(name).replace(/[!'()*]/g, char => `%${char.charCodeAt(0).toString(16).toUpperCase()}`)
  return `inline; filename="${fallback}"; filename*=UTF-8''${utf8}`
}

export default defineEventHandler(async (event) => {
  assertNotDemoMode('이미지 다운로드')
  setResponseHeader(event, 'cache-control', 'no-store')
  setResponseHeader(event, 'x-content-type-options', 'nosniff')
  const fail = (status: number, error: string) => {
    setResponseStatus(event, status)
    return { error }
  }

  const token = getRouterParam(event, 'token') ?? ''
  const downloads = useImageDownloads()
  const pending = downloads.peek(token)
  if (!pending || !(await useOAuthGrants()).hasConnection(pending.family)) return fail(404, GONE)

  const store = await useMemoStore()
  let file: { abs: string; type: string; size: number; name: string; stored?: boolean }
  try {
    if (pending.original) {
      file = await store.originalImageFile(pending.relPath)
    } else {
      const display = await store.imageFile(pending.relPath)
      file = { ...display, name: downloadNameOf(pending.relPath) }
    }
  } catch (error) {
    if (error instanceof MemoError) return fail(error.status, error.message)
    throw error
  }

  if (!downloads.consume(token)) return fail(404, GONE)

  const headers: Record<string, string | number> = {
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'content-type': file.type,
    'content-length': file.size,
    'content-disposition': inlineDisposition(file.name),
  }
  if (pending.original) {
    headers['x-memo-original'] = file.stored ? 'stored' : 'none'
  }
  setResponseHeaders(event, headers)

  console.info(`[mcp] download_image ${pending.memoId} (${pending.client})`)
  securityLog(event, 'mcp.tool', {
    tool: 'download_image',
    mode: 'read',
    client: pending.client,
    memoId: pending.memoId,
    original: pending.original,
    bytes: file.size,
  })
  return sendStream(event, createReadStream(file.abs))
})
