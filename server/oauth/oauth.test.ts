import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildMcpServer } from '../mcp/tools'
import { MemoStore } from '../memo/store'
import { clearClientCache, isAllowedClientId, loadClient, redirectAllowed, verifyPkce } from './client'
import { ACCESS_TTL_S, OAuthGrants, REFRESH_TTL_MS } from './grants'

const ORIGINS = ['https://claude.ai']
const DEFAULT_ORIGINS = ['https://claude.ai', 'https://chatgpt.com', 'https://orca.dev']
const CLAUDE_CODE = 'https://claude.ai/oauth/claude-code-client-metadata'
const ORCA = 'https://orca.dev/docs/oauth/client-metadata.json'
const RESOURCE = 'https://memo.example.com/mcp'
// RFC 7636 부록 B
const VERIFIER = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk'
const CHALLENGE = 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM'

function jsonFetch(body: unknown, status = 200) {
  return vi.fn(async () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }))
}

describe('클라이언트 확인 (Client ID Metadata Document)', () => {
  beforeEach(() => clearClientCache())

  it('허용한 출처의 HTTPS 문서만 — 비-HTTPS·사설 IP·SSRF·fragment·userinfo·dot-segment 차단', () => {
    expect(isAllowedClientId(CLAUDE_CODE, ORIGINS)).toBe(true)
    expect(isAllowedClientId(ORCA, DEFAULT_ORIGINS)).toBe(true)
    expect(isAllowedClientId('https://evil.example/oauth/x', DEFAULT_ORIGINS)).toBe(false)
    expect(isAllowedClientId('http://claude.ai/oauth/x', DEFAULT_ORIGINS)).toBe(false)
    expect(isAllowedClientId('http://orca.dev/docs/oauth/client-metadata.json', DEFAULT_ORIGINS)).toBe(false)
    expect(isAllowedClientId('http://evil.example/oauth/x', ['http://evil.example'])).toBe(false)
    expect(isAllowedClientId('https://claude.ai/', DEFAULT_ORIGINS)).toBe(false)
    expect(isAllowedClientId('https://orca.dev/', DEFAULT_ORIGINS)).toBe(false)
    expect(isAllowedClientId('https://orca.dev/docs/oauth/client-metadata.json#frag', DEFAULT_ORIGINS)).toBe(false)
    expect(isAllowedClientId('https://orca.dev/docs/oauth/client-metadata.json#', DEFAULT_ORIGINS)).toBe(false)
    expect(isAllowedClientId('https://user:pass@orca.dev/docs/oauth/client-metadata.json', DEFAULT_ORIGINS)).toBe(false)
    expect(isAllowedClientId('https://@orca.dev/docs/oauth/client-metadata.json', DEFAULT_ORIGINS)).toBe(false)
    expect(isAllowedClientId('https://orca.dev/docs/../oauth/client-metadata.json', DEFAULT_ORIGINS)).toBe(false)
    expect(isAllowedClientId('https://orca.dev/./docs/oauth/client-metadata.json', DEFAULT_ORIGINS)).toBe(false)
    for (const ssrf of [
      'http://127.0.0.1/meta.json',
      'https://127.0.0.1/meta.json',
      'https://[::1]/meta.json',
      'https://localhost/meta.json',
      'https://10.0.0.1/meta.json',
      'https://169.254.169.254/latest/meta-data',
      'https://192.168.1.1/meta.json',
    ]) {
      expect(isAllowedClientId(ssrf, DEFAULT_ORIGINS)).toBe(false)
    }
    expect(isAllowedClientId('not a url', DEFAULT_ORIGINS)).toBe(false)
  })

  it('Orca 신원 문서(CIMD) — client_name 정제·redirect: error 강제·루프백 리다이렉트 허용', async () => {
    const fetch = jsonFetch({
      client_id: ORCA,
      client_name: 'Orca',
      client_uri: 'https://orca.dev',
      application_type: 'native',
      redirect_uris: ['http://127.0.0.1/callback'],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    })
    const client = await loadClient(ORCA, { origins: DEFAULT_ORIGINS, fetch })
    expect(client).toEqual({
      clientId: ORCA,
      host: 'orca.dev',
      clientName: 'Orca',
      redirectUris: ['http://127.0.0.1/callback'],
    })
    expect(fetch).toHaveBeenCalledWith(ORCA, expect.objectContaining({ redirect: 'error' }))
    expect(redirectAllowed('http://127.0.0.1:54321/callback', client.redirectUris)).toBe(true)
    expect(redirectAllowed('http://127.0.0.1/callback', client.redirectUris)).toBe(true)
    expect(redirectAllowed('http://127.0.0.1:54321/other', client.redirectUris)).toBe(false)
    expect(redirectAllowed('http://localhost:54321/callback', client.redirectUris)).toBe(false)
  })

  it('문서를 읽어 돌아갈 주소를 얻는다', async () => {
    const fetch = jsonFetch({ client_id: CLAUDE_CODE, redirect_uris: ['http://localhost/callback'], token_endpoint_auth_method: 'none' })
    const client = await loadClient(CLAUDE_CODE, { origins: ORIGINS, fetch })
    expect(client).toEqual({ clientId: CLAUDE_CODE, host: 'claude.ai', redirectUris: ['http://localhost/callback'] })
  })

  it('허용하지 않은 출처는 읽으러 가지도 않는다', async () => {
    const fetch = jsonFetch({})
    await expect(loadClient('https://evil.example/c', { origins: ORIGINS, fetch })).rejects.toThrow('허용하지 않은')
    expect(fetch).not.toHaveBeenCalled()
  })

  it('ChatGPT 신원 문서 — 기본은 private_key_jwt 지만 none(PKCE 만)도 지원하면 받는다', async () => {
    const CHATGPT = 'https://chatgpt.com/oauth/client.json'
    const fetch = jsonFetch({
      client_id: CHATGPT,
      redirect_uris: ['https://chatgpt.com/connector_platform_oauth_redirect'],
      token_endpoint_auth_method: 'private_key_jwt',
      token_endpoint_auth_methods_supported: ['none', 'private_key_jwt'],
    })
    const client = await loadClient(CHATGPT, { origins: ['https://claude.ai', 'https://chatgpt.com'], fetch })
    expect(client).toMatchObject({ host: 'chatgpt.com', redirectUris: ['https://chatgpt.com/connector_platform_oauth_redirect'] })
    expect(redirectAllowed('https://chatgpt.com/connector_platform_oauth_redirect', client.redirectUris)).toBe(true)
  })

  it('문서의 client_id 가 다르거나, 돌아갈 주소가 없거나, 비밀을 쓰는 클라이언트면 거절', async () => {
    await expect(loadClient(CLAUDE_CODE, { origins: ORIGINS, fetch: jsonFetch({ client_id: 'https://claude.ai/other', redirect_uris: ['x'] }) })).rejects.toThrow('client_id')
    clearClientCache()
    await expect(loadClient(CLAUDE_CODE, { origins: ORIGINS, fetch: jsonFetch({ client_id: CLAUDE_CODE }) })).rejects.toThrow('redirect_uris')
    clearClientCache()
    await expect(
      loadClient(CLAUDE_CODE, { origins: ORIGINS, fetch: jsonFetch({ client_id: CLAUDE_CODE, redirect_uris: ['x'], token_endpoint_auth_method: 'client_secret_basic' }) }),
    ).rejects.toThrow('공개 클라이언트')
    clearClientCache()
    await expect(loadClient(CLAUDE_CODE, { origins: ORIGINS, fetch: jsonFetch(['not-an-object']) })).rejects.toThrow('모양이 다릅니다')
    clearClientCache()
    await expect(loadClient(CLAUDE_CODE, { origins: ORIGINS, fetch: jsonFetch({}, 404) })).rejects.toThrow('읽지 못했습니다')
  })

  it('돌아갈 주소는 신원 문서와 같은 출처나 루프백만 — 허용 출처의 문서라도 바깥으로 코드를 보내지 않는다', async () => {
    const fetch = jsonFetch({ client_id: CLAUDE_CODE, redirect_uris: ['https://evil.example/cb', 'https://claude.ai/api/mcp/auth_callback', 'http://localhost/callback'] })
    const client = await loadClient(CLAUDE_CODE, { origins: ORIGINS, fetch })
    expect(client.redirectUris).toEqual(['https://claude.ai/api/mcp/auth_callback', 'http://localhost/callback'])
    expect(redirectAllowed('https://evil.example/cb', client.redirectUris)).toBe(false)
    clearClientCache()
    await expect(loadClient(CLAUDE_CODE, { origins: ORIGINS, fetch: jsonFetch({ client_id: CLAUDE_CODE, redirect_uris: ['https://evil.example/cb'] }) })).rejects.toThrow('같은 출처')
  })

  it('큰 문서는 상한에서 끊는다 — Content-Length 가 없어도', async () => {
    let pulled = 0
    const endless = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled++
        controller.enqueue(new Uint8Array(16 * 1024).fill(32))
      },
    })
    const fetch = vi.fn(async () => new Response(endless, { status: 200 }))
    await expect(loadClient(CLAUDE_CODE, { origins: ORIGINS, fetch })).rejects.toThrow('너무 큽니다')
    // 64KB 를 넘는 순간 멈췄다 — 끝없이 읽지 않았다
    expect(pulled).toBeLessThan(10)
    clearClientCache()
    const declared = vi.fn(async () => new Response('{}', { status: 200, headers: { 'content-length': String(10 * 1024 * 1024) } }))
    await expect(loadClient(CLAUDE_CODE, { origins: ORIGINS, fetch: declared })).rejects.toThrow('너무 큽니다')
  })

  it('돌아갈 주소: 정확히 같아야 하고, 포트가 없는 루프백만 임의 포트를 허용한다 (RFC 8252 §7.3)', () => {
    const registered = [
      'https://claude.ai/api/mcp/auth_callback',
      'http://localhost/callback',
      'http://127.0.0.1/callback',
      'http://[::1]/callback',
      'http://127.0.0.1:8080/fixed',
    ]
    expect(redirectAllowed('https://claude.ai/api/mcp/auth_callback', registered)).toBe(true)
    expect(redirectAllowed('http://localhost:3118/callback', registered)).toBe(true)
    expect(redirectAllowed('http://127.0.0.1:51234/callback', registered)).toBe(true)
    expect(redirectAllowed('http://[::1]:54321/callback', registered)).toBe(true)
    expect(redirectAllowed('http://127.0.0.1:8080/fixed', registered)).toBe(true)
    expect(redirectAllowed('http://127.0.0.1:9999/fixed', registered)).toBe(false)
    expect(redirectAllowed('http://127.0.0.1:0/callback', registered)).toBe(false)
    expect(redirectAllowed('http://localhost:3118/other', registered)).toBe(false)
    expect(redirectAllowed('http://127.0.0.1:51234/callback?extra=1', registered)).toBe(false)
    expect(redirectAllowed('http://127.0.0.1:51234/callback#frag', registered)).toBe(false)
    expect(redirectAllowed('http://evil@127.0.0.1:51234/callback', registered)).toBe(false)
    expect(redirectAllowed('https://127.0.0.1:51234/callback', registered)).toBe(false)
    expect(redirectAllowed('https://claude.ai/api/mcp/auth_callback#frag', registered)).toBe(false)
    expect(redirectAllowed('https://claude.ai:8443/api/mcp/auth_callback', registered)).toBe(false)
    expect(redirectAllowed('https://evil.example/api/mcp/auth_callback', registered)).toBe(false)
    expect(redirectAllowed('http://localhost.evil.example:3118/callback', registered)).toBe(false)
  })

  it('PKCE S256 (RFC 7636 예시)', () => {
    expect(verifyPkce(VERIFIER, CHALLENGE)).toBe(true)
    expect(verifyPkce(`${VERIFIER.slice(0, -1)}A`, CHALLENGE)).toBe(false)
    expect(verifyPkce('짧음', CHALLENGE)).toBe(false)
  })
})

describe('승인·토큰 (OAuthGrants)', () => {
  let dir: string
  let now: number
  let grants: OAuthGrants
  const request = { clientId: CLAUDE_CODE, clientHost: 'claude.ai', redirectUri: 'http://localhost:3118/callback', state: 's', codeChallenge: CHALLENGE, scope: 'memo', resource: RESOURCE }

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'memo-oauth-'))
    now = Date.UTC(2026, 9, 16, 12)
    grants = new OAuthGrants(join(dir, 'oauth'), () => now)
    await grants.init()
  })

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  async function connect() {
    const id = grants.createRequest(request)
    const approved = grants.approve(id)!
    return grants.exchangeCode({ code: approved.code, clientId: CLAUDE_CODE, redirectUri: request.redirectUri, codeVerifier: VERIFIER, resource: RESOURCE })
  }

  it('승인 → 코드 교환 → 접근 토큰이 MCP 주소에서만, 1시간 동안 통한다', async () => {
    const tokens = await connect()
    expect(tokens).toMatchObject({ token_type: 'Bearer', expires_in: ACCESS_TTL_S, scope: 'memo' })
    expect(grants.verifyAccess(tokens.access_token, RESOURCE)).toMatchObject({ cid: CLAUDE_CODE, scope: 'memo' })
    expect(grants.verifyAccess(tokens.access_token, 'https://other.example/mcp')).toBeNull()
    expect(grants.verifyAccess(`${tokens.access_token}x`, RESOURCE)).toBeNull()
    now += ACCESS_TTL_S * 1000
    expect(grants.verifyAccess(tokens.access_token, RESOURCE)).toBeNull()
  })

  it('코드는 한 번만, 1분 안에, 승인 때와 같은 클라이언트·주소·resource·PKCE 로만', async () => {
    const id = grants.createRequest(request)
    const { code } = grants.approve(id)!
    const base = { code, clientId: CLAUDE_CODE, redirectUri: request.redirectUri, codeVerifier: VERIFIER, resource: RESOURCE }
    await expect(grants.exchangeCode({ ...base, codeVerifier: `${VERIFIER.slice(0, -1)}A` })).rejects.toMatchObject({ code: 'invalid_grant' })
    // 실패해도 코드는 지워진다
    await expect(grants.exchangeCode(base)).rejects.toMatchObject({ code: 'invalid_grant' })

    for (const wrong of [{ clientId: 'https://claude.ai/x' }, { redirectUri: 'http://localhost:9/callback' }, { resource: 'https://other/mcp' }]) {
      const again = grants.approve(grants.createRequest(request))!
      await expect(grants.exchangeCode({ ...base, code: again.code, ...wrong })).rejects.toMatchObject({ code: 'invalid_grant' })
    }
    const late = grants.approve(grants.createRequest(request))!
    now += 61_000
    await expect(grants.exchangeCode({ ...base, code: late.code })).rejects.toMatchObject({ code: 'invalid_grant' })
  })

  it('승인 요청은 10분, 거절하면 사라진다', () => {
    const id = grants.createRequest(request)
    expect(grants.getRequest(id)).toMatchObject({ clientHost: 'claude.ai' })
    expect(grants.deny(id)).toMatchObject({ redirectUri: request.redirectUri })
    expect(grants.getRequest(id)).toBeNull()
    const late = grants.createRequest(request)
    now += 10 * 60 * 1000 + 1
    expect(grants.approve(late)).toBeNull()
  })

  it('갱신 토큰은 쓸 때마다 바뀌고, 이미 바꾼 것이 다시 오면 그 연결을 끊는다', async () => {
    const first = await connect()
    const second = await grants.refresh({ refreshToken: first.refresh_token, clientId: CLAUDE_CODE, resource: RESOURCE })
    expect(second.refresh_token).not.toBe(first.refresh_token)
    expect(grants.verifyAccess(second.access_token, RESOURCE)).not.toBeNull()

    await expect(grants.refresh({ refreshToken: first.refresh_token, clientId: CLAUDE_CODE, resource: RESOURCE })).rejects.toMatchObject({ code: 'invalid_grant' })
    expect(grants.connections()).toEqual([])
    expect(grants.verifyAccess(second.access_token, RESOURCE)).toBeNull()
    await expect(grants.refresh({ refreshToken: second.refresh_token, clientId: CLAUDE_CODE, resource: RESOURCE })).rejects.toMatchObject({ code: 'invalid_grant' })
  })

  it('갱신 토큰은 다른 클라이언트·만료 후에는 안 된다', async () => {
    const tokens = await connect()
    await expect(grants.refresh({ refreshToken: tokens.refresh_token, clientId: 'https://claude.ai/x', resource: null })).rejects.toMatchObject({ code: 'invalid_grant' })
    now += REFRESH_TTL_MS + 1
    await expect(grants.refresh({ refreshToken: tokens.refresh_token, clientId: CLAUDE_CODE, resource: null })).rejects.toMatchObject({ code: 'invalid_grant' })
  })

  it('끊기: 하나 / 전부(서명 키도 바꿔 나간 접근 토큰까지 무효)', async () => {
    const a = await connect()
    const b = await connect()
    expect(grants.connections()).toHaveLength(2)
    const idA = grants.verifyAccess(a.access_token, RESOURCE)!.fam
    await grants.revoke(idA)
    expect(grants.verifyAccess(a.access_token, RESOURCE)).toBeNull()
    expect(grants.verifyAccess(b.access_token, RESOURCE)).not.toBeNull()
    await grants.revokeAll()
    expect(grants.verifyAccess(b.access_token, RESOURCE)).toBeNull()
    expect(grants.connections()).toEqual([])
  })

  it('서버가 다시 떠도 연결이 이어진다. 파일은 600', async () => {
    const tokens = await connect()
    const reloaded = new OAuthGrants(join(dir, 'oauth'), () => now)
    await reloaded.init()
    expect(reloaded.verifyAccess(tokens.access_token, RESOURCE)).not.toBeNull()
    await expect(reloaded.refresh({ refreshToken: tokens.refresh_token, clientId: CLAUDE_CODE, resource: RESOURCE })).resolves.toMatchObject({ token_type: 'Bearer' })
    for (const file of ['key', 'grants.json']) expect((await stat(join(dir, 'oauth', file))).mode & 0o777).toBe(0o600)
  })

  it('Orca CIMD 전 흐름: 임시 포트 승인 → 정확한 redirect_uri 토큰 교환 → 갱신 → MCP 요청 → 목록 표시 및 연결 해제', async () => {
    clearClientCache()
    const orcaFetch = jsonFetch({
      client_id: ORCA,
      client_name: 'Orca',
      client_uri: 'https://orca.dev',
      application_type: 'native',
      redirect_uris: ['http://127.0.0.1/callback'],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    })
    const client = await loadClient(ORCA, { origins: DEFAULT_ORIGINS, fetch: orcaFetch })
    const redirectUri = 'http://127.0.0.1:54321/callback'
    expect(redirectAllowed(redirectUri, client.redirectUris)).toBe(true)

    const reqId = grants.createRequest({
      clientId: client.clientId,
      clientHost: client.host,
      clientName: client.clientName,
      redirectUri,
      state: 'orca-state',
      codeChallenge: CHALLENGE,
      scope: 'memo',
      resource: RESOURCE,
    })
    expect(grants.getRequest(reqId)).toMatchObject({ clientHost: 'orca.dev', clientName: 'Orca', redirectUri })

    // 토큰 교환 시 승인 때와 다른 포트(또는 포트 없는 원형 URI)로 보내면 반드시 실패
    const wrongPortApproved = grants.approve(reqId)!
    await expect(
      grants.exchangeCode({
        code: wrongPortApproved.code,
        clientId: ORCA,
        redirectUri: 'http://127.0.0.1/callback',
        codeVerifier: VERIFIER,
        resource: RESOURCE,
      }),
    ).rejects.toMatchObject({ code: 'invalid_grant' })

    // 정상 승인 → 코드 교환 → 접근 토큰 검증 → 갱신
    const reqId2 = grants.createRequest({
      clientId: client.clientId,
      clientHost: client.host,
      clientName: client.clientName,
      redirectUri,
      state: 'orca-state-2',
      codeChallenge: CHALLENGE,
      scope: 'memo',
      resource: RESOURCE,
    })
    const approved = grants.approve(reqId2)!
    const issued = await grants.exchangeCode({
      code: approved.code,
      clientId: ORCA,
      redirectUri,
      codeVerifier: VERIFIER,
      resource: RESOURCE,
    })
    const claims = grants.verifyAccess(issued.access_token, RESOURCE)
    expect(claims).toMatchObject({ cid: ORCA, scope: 'memo', aud: RESOURCE })

    const refreshed = await grants.refresh({ refreshToken: issued.refresh_token, clientId: ORCA, resource: RESOURCE })
    const refreshedClaims = grants.verifyAccess(refreshed.access_token, RESOURCE)
    expect(refreshedClaims).toMatchObject({ cid: ORCA, fam: claims!.fam })

    // MCP 서버 호출 검증
    await mkdir(join(dir, 'memos'))
    const store = new MemoStore(join(dir, 'memos'))
    await store.init()
    const mcpServer = buildMcpServer({ store, issuer: 'https://memo.example.com', client: new URL(refreshedClaims!.cid).host })
    const [a, b] = InMemoryTransport.createLinkedPair()
    const mcpClient = new Client({ name: 'orca-test', version: '1.0.0' })
    await Promise.all([mcpServer.connect(a), mcpClient.connect(b)])
    const created = await mcpClient.callTool({ name: 'create_memo', arguments: { title: 'Orca 연동 메모', content: '본문\n' } })
    expect(created.isError).not.toBe(true)
    const listed = await mcpClient.callTool({ name: 'list_memos', arguments: {} })
    const listedText = (listed.content as { type: string; text: string }[])[0]?.text ?? ''
    expect(JSON.parse(listedText).memos.map((m: { title: string }) => m.title)).toEqual(['Orca 연동 메모'])
    await mcpClient.close()

    // /ai 연결 목록에 Orca (orca.dev) 표시 및 연결 해제
    const conns = grants.connections()
    expect(conns).toHaveLength(1)
    expect(conns[0]).toMatchObject({ id: claims!.fam, clientHost: 'orca.dev', clientName: 'Orca' })

    // 서버 재시작 후에도 clientName 보존
    const reloaded = new OAuthGrants(join(dir, 'oauth'), () => now)
    await reloaded.init()
    expect(reloaded.connections()[0]).toMatchObject({ id: claims!.fam, clientHost: 'orca.dev', clientName: 'Orca' })

    // 연결 해제 시 접근 토큰·갱신 토큰 모두 즉시 무효
    await reloaded.revoke(claims!.fam)
    expect(reloaded.connections()).toEqual([])
    expect(reloaded.verifyAccess(refreshed.access_token, RESOURCE)).toBeNull()
    await expect(reloaded.refresh({ refreshToken: refreshed.refresh_token, clientId: ORCA, resource: RESOURCE })).rejects.toMatchObject({ code: 'invalid_grant' })
  })

  it('기존 grants.json 에 clientName 이 없는 연결도 호환 로드한다', async () => {
    const tokens = await connect()
    const grantsPath = join(dir, 'oauth', 'grants.json')
    const raw = JSON.parse(await readFile(grantsPath, 'utf8'))
    for (const family of Object.values(raw.families) as Record<string, unknown>[]) delete family.clientName
    await writeFile(grantsPath, JSON.stringify(raw), { mode: 0o600 })

    const reloaded = new OAuthGrants(join(dir, 'oauth'), () => now)
    await reloaded.init()
    expect(reloaded.verifyAccess(tokens.access_token, RESOURCE)).not.toBeNull()
    expect(reloaded.connections()).toEqual([expect.objectContaining({ clientHost: 'claude.ai' })])
    expect(reloaded.connections()[0]).not.toHaveProperty('clientName')
  })
})
