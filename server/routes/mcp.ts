/**
 * MCP 끝점 (Streamable HTTP, 세션 없음, JSON 응답) — 설계: _docs/active/planning/2026-10-16-mcp-connector.md.
 *
 * 토큰이 없거나 틀리면 SDK 에 넘기기 전에 401 + `WWW-Authenticate: Bearer resource_metadata=…` — claude.ai 는 이 응답을 보고
 * 로그인을 시작한다(200 안의 오류로는 시작하지 않는다). 요청마다 서버를 새로 만든다 — 상태는 MemoStore 에만 있다.
 */
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { buildMcpServer } from '../mcp/tools'
import { getClientIp, securityLog } from '../utils/client-info'
import { assertNotDemoMode } from '../utils/demo-mode'
import { mcpLimiter } from '../utils/rate-limit'

export default defineEventHandler(async (event) => {
  assertNotDemoMode('AI 연결(MCP)')
  if (event.method !== 'POST') {
    // 서버가 먼저 보내는 알림(SSE)이나 세션이 없다
    setResponseHeader(event, 'allow', 'POST')
    throw createError({ statusCode: 405, statusMessage: 'Method Not Allowed' })
  }

  const limit = mcpLimiter.consume(getClientIp(event))
  if (!limit.allowed) {
    securityLog(event, 'mcp.rate_limited', { retryAfterSec: limit.retryAfterSec })
    setResponseHeader(event, 'retry-after', limit.retryAfterSec)
    setResponseStatus(event, 429)
    return { error: 'rate_limited', error_description: '요청이 너무 많습니다. 잠시 후 다시 시도하세요' }
  }

  const { issuer, resource, resourceMetadata } = oauthUrls(event)
  const header = getRequestHeader(event, 'authorization') ?? ''
  const token = /^Bearer\s+(.+)$/i.exec(header)?.[1]?.trim() ?? ''
  const claims = token ? (await useOAuthGrants()).verifyAccess(token, resource) : null
  if (!claims) {
    oauthLog(event, `MCP 401 (${token ? '토큰 무효' : '토큰 없음'})`)
    securityLog(event, 'mcp.401', { reason: token ? 'invalid_token' : 'missing_token' })
    // 🔴 헤더 값은 ASCII 만 — 한국어를 넣었더니 Node 가 헤더를 거부해 401 대신 500 이 났다(만료·끊긴 토큰, 2026-10-16 e2e).
    //    그러면 Claude 가 갱신·재로그인을 시작하지 못한다. 한국어 설명은 본문에만 둔다
    const error = token ? 'error="invalid_token", error_description="The access token is expired or revoked", ' : ''
    setResponseHeader(event, 'www-authenticate', `Bearer ${error}resource_metadata="${resourceMetadata}", scope="${MCP_SCOPE}"`)
    setResponseStatus(event, 401)
    return { error: 'invalid_token', error_description: token ? '토큰이 만료됐거나 연결이 끊겼습니다' : '로그인이 필요합니다' }
  }
  if (!claims.scope.split(' ').includes(MCP_SCOPE)) {
    oauthLog(event, 'MCP 403 (범위 부족)')
    securityLog(event, 'mcp.403', { reason: 'insufficient_scope' })
    setResponseHeader(event, 'www-authenticate', `Bearer error="insufficient_scope", scope="${MCP_SCOPE}", resource_metadata="${resourceMetadata}"`)
    setResponseStatus(event, 403)
    return { error: 'insufficient_scope' }
  }

  const sync = useCalendarSync()
  const uploads = useImageUploads()
  const downloads = useImageDownloads()
  const client = new URL(claims.cid).host
  const server = buildMcpServer({
    store: await useMemoStore(),
    issuer,
    notify: (memo) => sync?.notify(memo),
    notifyRemoved: (id) => sync?.notifyRemoved(id),
    log: (message) => console.info(message),
    logTool: (entry) => securityLog(event, 'mcp.tool', entry),
    client,
    createImageUpload: (memoId) => {
      const { token: upload, expiresAt } = uploads.create({ memoId, family: claims.fam, client })
      return { url: `${issuer}/mcp/uploads/${upload}`, expiresAt }
    },
    createImageDownload: ({ memoId, relPath, original }) => {
      const { token: download, expiresAt } = downloads.create({ memoId, relPath, original, family: claims.fam, client })
      return { url: `${issuer}/mcp/downloads/${download}`, expiresAt }
    },
  })
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })
  event.node.res.on('close', () => {
    void transport.close()
    void server.close()
  })
  const body: unknown = await readBody(event)
  // 연결 확인용 — 도구 호출은 tools.ts 가 따로 적는다. 연결 직후 initialize·tools/list 가 오면 붙은 것이다
  const method = typeof body === 'object' && body !== null && 'method' in body ? String(body.method) : ''
  if (method === 'initialize' || method === 'tools/list') oauthLog(event, `MCP ${method} (${client})`)
  await server.connect(transport)
  await transport.handleRequest(event.node.req, event.node.res, body)
})
