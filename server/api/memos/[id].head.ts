export default defineMemoHandler(async (event, store) => {
  const memo = await store.get(memoIdParam(event))
  const etag = memoEtag(memo)
  setResponseHeader(event, 'etag', etag)
  if (matchesIfNoneMatch(getRequestHeader(event, 'if-none-match'), etag)) {
    return sendNoContent(event, 304)
  }
  return sendNoContent(event, 200)
})
