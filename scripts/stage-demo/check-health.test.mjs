import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import http from 'node:http'
import { resolve } from 'node:path'
import test from 'node:test'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)
const SCRIPT = resolve(import.meta.dirname, 'check-health.sh')

async function withServer(handler, fn) {
  const server = http.createServer(handler)
  await new Promise((done) => server.listen(0, '127.0.0.1', done))
  const { port } = server.address()
  try {
    return await fn(`http://127.0.0.1:${port}/api/health`)
  } finally {
    await new Promise((done) => server.close(done))
  }
}

async function runCheck(url, attempts = 1) {
  try {
    const res = await execFileAsync('bash', [SCRIPT, url, String(attempts), '0', '3'])
    return { code: 0, stdout: res.stdout, stderr: res.stderr }
  } catch (err) {
    return { code: err.code ?? 1, stdout: err.stdout ?? '', stderr: err.stderr ?? '' }
  }
}

test('HTTP 200 과 {"ok":true} 응답만 헬스체크를 통과한다', async () => {
  await withServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end('{"ok":true}')
  }, async (url) => {
    const res = await runCheck(url)
    assert.equal(res.code, 0)
    assert.match(res.stdout, /HTTP 200/)
  })

  await withServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end('{ "ok": true }')
  }, async (url) => {
    const res = await runCheck(url)
    assert.equal(res.code, 0)
  })
})

test('Cloudflare Access 302 리다이렉트는 실패하고 상태 코드와 Location 헤더를 출력한다', async () => {
  await withServer((_req, res) => {
    res.writeHead(302, {
      location: 'https://jundevlog.cloudflareaccess.com/cdn-cgi/access/login/memo-test.jun-devlog.win',
      'content-type': 'text/html',
    })
    res.end('<html><title>302 Found</title></html>')
  }, async (url) => {
    const res = await runCheck(url)
    assert.notEqual(res.code, 0)
    assert.match(res.stderr, /실제 HTTP 302/)
    assert.match(res.stderr, /jundevlog\.cloudflareaccess\.com/)
  })
})

test('HTTP 502 와 본문 불일치(200 HTML / ok:false / not_ok:true)는 모두 실패한다', async () => {
  for (const [status, body, expected] of [
    [502, 'error code: 502', /실제 HTTP 502/],
    [200, '<html><title>Sign in</title></html>', /실제 HTTP 200/],
    [200, '{"ok":false}', /실제 HTTP 200/],
    [200, '{"not_ok":true}', /실제 HTTP 200/],
  ]) {
    await withServer((_req, res) => {
      res.writeHead(status, { 'content-type': 'text/plain' })
      res.end(body)
    }, async (url) => {
      const res = await runCheck(url)
      assert.notEqual(res.code, 0)
      assert.match(res.stderr, expected)
    })
  }
})

test('초기 502 이후 재시도에서 200 {"ok":true} 가 오면 통과한다', async () => {
  let count = 0
  await withServer((_req, res) => {
    count++
    if (count < 2) {
      res.writeHead(502, { 'content-type': 'text/plain' })
      res.end('error code: 502')
      return
    }
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end('{"ok":true}')
  }, async (url) => {
    const res = await runCheck(url, 3)
    assert.equal(res.code, 0)
    assert.equal(count, 2)
  })
})
