import { createReadStream } from 'node:fs'

/**
 * 외부 공개 메모의 이미지 — `?src=<본문 속 경로>`. 그 메모가 본문에서 참조하는 이미지만 준다 (store.publicImage).
 * 공개를 끄면 바로 막혀야 하므로 `private, no-cache` 로 매 요청 공개 권한을 재검증하고,
 * 공개가 유지 중이고 ETag 가 일치하면 304 로 본문 재전송을 생략한다.
 */
export default defineMemoHandler(async (event, store) => {
  const file = await store.publicImage(memoIdParam(event), queryString(event, 'src'))
  setResponseHeaders(event, {
    'cache-control': 'private, no-cache',
    'etag': file.etag,
    'x-content-type-options': 'nosniff',
  })
  if (matchesIfNoneMatch(getRequestHeader(event, 'if-none-match'), file.etag)) {
    return sendNoContent(event, 304)
  }
  setResponseHeaders(event, {
    'content-type': file.type,
    'content-length': file.size,
  })
  return sendStream(event, createReadStream(file.abs))
})
