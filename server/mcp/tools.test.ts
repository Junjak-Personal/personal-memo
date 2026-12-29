import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MCP_DIAGRAM_MARKER, parseDrawing } from '../../shared/utils/memo-drawing'
import { MemoStore } from '../memo/store'
import { buildMcpServer } from './tools'

let root: string
let store: MemoStore
let client: Client
const notify = vi.fn()
const notifyRemoved = vi.fn()
const log = vi.fn()
const logTool = vi.fn()
const createImageUpload = vi.fn((memoId: string) => ({ url: `http://memo.test/mcp/uploads/t-${memoId}`, expiresAt: Date.UTC(2026, 9, 16, 1, 10) }))
const createImageDownload = vi.fn(({ memoId, relPath, original }: { memoId: string; relPath: string; original: boolean }) => ({
  url: `http://memo.test/mcp/downloads/d-${memoId}-${original ? 'orig' : 'disp'}-${relPath.split('/').at(-1)}`,
  expiresAt: Date.UTC(2026, 9, 16, 1, 20),
}))

const PNG_1X1 = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53, 0xde,
])
const JPG_ORIG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01])

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'memo-mcp-'))
  await mkdir(join(root, 'memos'))
  store = new MemoStore(join(root, 'memos'))
  await store.init()
  const server = buildMcpServer({
    store,
    issuer: 'https://memo.test',
    notify,
    notifyRemoved,
    log,
    logTool,
    client: 'claude.ai',
    createImageUpload,
    createImageDownload,
  })
  const [a, b] = InMemoryTransport.createLinkedPair()
  client = new Client({ name: 'test', version: '1' })
  await Promise.all([server.connect(a), client.connect(b)])
  notify.mockClear()
  notifyRemoved.mockClear()
  log.mockClear()
  logTool.mockClear()
  createImageUpload.mockClear()
  createImageDownload.mockClear()
})

afterEach(async () => {
  await client.close()
  await rm(root, { recursive: true, force: true })
})

interface ToolText {
  isError?: boolean
  content: { type: string; text: string }[]
}

async function call(name: string, args: Record<string, unknown> = {}) {
  const result = (await client.callTool({ name, arguments: args })) as ToolText
  const text = result.content[0]?.text ?? ''
  return { isError: result.isError === true, text, data: result.isError ? null : JSON.parse(text) }
}

describe('MCP 도구', () => {
  it('도구 목록 — 영구 삭제 도구는 없다', async () => {
    const { tools } = await client.listTools()
    expect(tools.map((t) => t.name).sort()).toEqual(
      [
        'calendar',
        'create_folder',
        'create_image_download',
        'create_image_upload',
        'create_memo',
        'insert_diagram',
        'list_memos',
        'list_todos',
        'move_memo',
        'read_memo',
        'search_memos',
        'set_todo',
        'trash_memo',
        'update_memo',
      ].sort(),
    )
    expect(tools.find((t) => t.name === 'read_memo')?.annotations?.readOnlyHint).toBe(true)
    expect(tools.find((t) => t.name === 'create_image_download')?.annotations?.readOnlyHint).toBe(true)
    expect(tools.find((t) => t.name === 'trash_memo')?.annotations?.destructiveHint).toBe(true)
  })

  it('만들기 — 없는 폴더는 거절, 폴더를 만들고 나면 된다. 캘린더 알림·기록', async () => {
    const missing = await call('create_memo', { folder: '업무', title: '회의록', content: '## 안건\n' })
    expect(missing.isError).toBe(true)
    await call('create_folder', { name: '업무' })
    const created = await call('create_memo', { folder: '업무', title: '회의록', content: '## 안건\n', date: '2026-10-20', tags: ['업무'] })
    expect(created.data).toMatchObject({ title: '회의록', folder: '업무', date: '2026-10-20', tags: ['업무'], todo: null })
    expect(created.data).not.toHaveProperty('priority')
    const file = await readFile(join(root, 'memos/업무/회의록.md'), 'utf8')
    expect(file).toContain('## 안건')
    expect(notify).toHaveBeenCalledTimes(1)
    expect(log).toHaveBeenCalledWith(expect.stringContaining('[mcp] create_memo'))
  })

  it('내부 링크로 바로 읽고 반환된 ID와 버전으로 수정한다', async () => {
    const { id } = (await call('create_memo', { title: '노트' })).data
    const read = await call('read_memo', { id: `https://memo.test/m/${id}` })
    expect(read.data.id).toBe(id)
    expect((await call('update_memo', { id, version: read.data.version, content: '수정' })).isError).toBe(false)
    for (const link of [`https://other.test/m/${id}`, `https://memo.test/ext/${id}`, '/m/%FF']) {
      expect((await call('read_memo', { id: link })).isError).toBe(true)
    }
    await mkdir(join(root, 'memos', '자료'))
    await writeFile(join(root, 'memos', '자료', 'A #1.md'), '본문')
    const pathId = 'p:자료/A #1.md'
    expect((await call('read_memo', { id: '/m/' + encodeURIComponent(pathId) })).data.id).toBe(pathId)
  })

  it('잘못된 날짜는 거절된다', async () => {
    expect((await call('create_memo', { title: 'x', date: '2026-13-40' })).isError).toBe(true)
    expect((await call('create_memo', { title: 'x', date: '10월 20일' })).isError).toBe(true)
  })

  it('고치기 — 읽은 version 으로만. 준 필드만 바뀐다', async () => {
    const memo = (await call('create_memo', { title: '노트', content: '첫 줄\n', date: '2026-10-20', tags: ['a'] })).data
    const read = (await call('read_memo', { id: memo.id })).data
    expect(read).toMatchObject({ content: '첫 줄\n', version: expect.any(String) })

    const renamed = await call('update_memo', { id: memo.id, version: read.version, title: '새 노트' })
    expect(renamed.data).toMatchObject({ title: '새 노트', date: '2026-10-20', tags: ['a'] })
    expect((await call('read_memo', { id: memo.id })).data.content).toBe('첫 줄\n')

    // 그 사이 바뀌었다 — 옛 version 은 거절, 파일은 그대로
    const stale = await call('update_memo', { id: memo.id, version: read.version, content: '덮어쓰기\n' })
    expect(stale.isError).toBe(true)
    expect(stale.text).toContain('read_memo')
    expect((await call('read_memo', { id: memo.id })).data.content).toBe('첫 줄\n')

    const fresh = (await call('read_memo', { id: memo.id })).data
    const cleared = await call('update_memo', { id: memo.id, version: fresh.version, date: null })
    expect(cleared.data).toMatchObject({ date: null, dateEnd: null })
  })

  it('다이어그램 — Excalidraw 블록을 만들고 기존 본문과 메타데이터를 보존한다', async () => {
    const content = '## 기존 기록\n\n```txt\n열린 코드 블록도 그대로\n'
    const created = await call('create_memo', { title: '설계', content, date: '2026-12-01', tags: ['업무'] })
    const args = {
      id: created.data.id,
      version: created.data.version,
      height: 460,
      nodes: [
        { id: 'request', label: '요청 <검토> & 승인', column: 0, row: 0, shape: 'ellipse' },
        { id: 'decision', label: '결정', column: 1, row: 0, shape: 'diamond' },
      ],
      edges: [{ from: 'request', to: 'decision', label: '확인' }],
    }
    const inserted = await call('insert_diagram', args)
    expect(inserted.isError, inserted.text).toBe(false)
    expect(inserted.data).toMatchObject({ id: args.id, title: '설계', tags: ['업무'], date: '2026-12-01', nodeCount: 2, edgeCount: 1 })
    expect(inserted.data.version).not.toBe(args.version)

    const saved = (await call('read_memo', { id: args.id })).data
    const attribute = /^<div data-memo-drawing="([^"]+)"><\/div>\n\n/.exec(saved.content)?.[1]
    if (!attribute) throw new Error('저장된 본문에서 그림 블록을 찾을 수 없습니다')
    expect(attribute).toContain('&lt;검토&gt; &amp; 승인')
    expect(saved.content.endsWith(content)).toBe(true)
    const record = parseDrawing(attribute.replaceAll('&quot;', '"').replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&'))
    expect(record).toMatchObject({ version: 1, height: 460, scene: expect.any(String) })
    if (!record?.scene) throw new Error('그림 블록에 Excalidraw 데이터가 없습니다')
    const scene = JSON.parse(record.scene)
    expect(scene).toMatchObject({ type: 'excalidraw', version: 2, files: {} })
    expect(scene.elements).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'ellipse', id: expect.any(String), customData: { [MCP_DIAGRAM_MARKER]: true } }),
      expect.objectContaining({ type: 'diamond', id: expect.any(String) }),
      expect.objectContaining({ type: 'text', originalText: '요청 <검토> & 승인' }),
      expect.objectContaining({ type: 'arrow', startBinding: { elementId: expect.any(String), focus: 0, gap: expect.any(Number) }, endBinding: { elementId: expect.any(String), focus: 0, gap: expect.any(Number) } }),
    ]))

    const retry = await call('insert_diagram', args)
    expect(retry.isError).toBe(true)
    expect(retry.text).toContain('read_memo')
    expect((await call('read_memo', { id: args.id })).data.content).toBe(saved.content)
  })

  it('다이어그램 — 없는 노드로 향하는 연결은 저장 전에 거절한다', async () => {
    const created = await call('create_memo', { title: '원본', content: '원래 본문\n' })
    const invalid = await call('insert_diagram', {
      id: created.data.id,
      version: created.data.version,
      nodes: [{ id: 'a', label: '시작', column: 0, row: 0 }],
      edges: [{ from: 'a', to: 'missing' }],
    })
    expect(invalid.isError).toBe(true)
    expect(invalid.text).toContain('없는 노드')
    expect((await call('read_memo', { id: created.data.id })).data).toMatchObject({ content: '원래 본문\n', version: created.data.version })
  })

  it('할 일·검색·캘린더', async () => {
    const a = (await call('create_memo', { title: '보고서', date: '2026-10-21', todo: true, tags: ['업무'] })).data
    await call('create_memo', { title: '장보기', todo: true })
    await call('set_todo', { id: a.id, state: 'done' })
    const todos = (await call('list_todos', { includeDone: true })).data
    expect(todos.open.map((t: { title: string }) => t.title)).toEqual(['장보기'])
    expect(todos.done.map((t: { title: string }) => t.title)).toEqual(['보고서'])
    expect((await call('search_memos', { query: '#업무' })).data.map((h: { title: string }) => h.title)).toEqual(['보고서'])
    // 끝낸 할 일은 일정에서 빠진다
    expect((await call('calendar', { from: '2026-10-01', to: '2026-10-31' })).data.scheduled).toEqual([])
    await call('set_todo', { id: a.id, state: 'none' })
    expect((await call('read_memo', { id: a.id })).data).toMatchObject({ todo: null, folder: '' })
  })

  it('할 일 순서는 날짜 빠른 순(날짜 없는 것은 맨 아래), 같은 날짜는 중요도순. 할 일은 「할 일」 폴더에 생긴다', async () => {
    await call('create_folder', { name: '업무' })
    const later = (await call('create_memo', { folder: '업무', title: '나중', date: '2026-11-02', todo: true })).data
    expect(later).toMatchObject({ folder: '할 일', priority: 'medium' })
    await call('create_memo', { title: '먼저-하', date: '2026-11-01', todo: true, priority: 'low' })
    await call('create_memo', { title: '먼저-상', date: '2026-11-01', todo: true, priority: 'high' })
    await call('create_memo', { title: '날짜 없음-상', todo: true, priority: 'high' })
    await call('create_memo', { title: '날짜 없음-하', todo: true, priority: 'low' })
    const titles = async () => (await call('list_todos', {})).data.open.map((t: { title: string }) => t.title)
    expect(await titles()).toEqual(['먼저-상', '먼저-하', '나중', '날짜 없음-상', '날짜 없음-하'])

    expect((await call('set_todo', { id: later.id, priority: 'high' })).data).toMatchObject({ todo: 'open', priority: 'high' })
    expect((await call('set_todo', { id: later.id })).isError).toBe(true)
    expect((await call('set_todo', { id: later.id, state: 'none', priority: 'high' })).isError).toBe(true)

    // 「할 일」 폴더 밖으로 옮기면 일반 메모, 다시 넣으면 할 일
    expect((await call('move_memo', { id: later.id, folder: '업무' })).data).toMatchObject({ todo: null, folder: '업무' })
    expect((await call('move_memo', { id: later.id, folder: '할 일' })).data).toMatchObject({ todo: 'open', priority: 'medium' })
  })

  it('옮기기·휴지통 — 휴지통은 되살릴 수 있는 이동이다', async () => {
    await call('create_folder', { name: '보관' })
    const memo = (await call('create_memo', { title: '옛 메모', content: '본문\n' })).data
    expect((await call('move_memo', { id: memo.id, folder: '보관' })).data).toMatchObject({ folder: '보관' })
    const trashed = await call('trash_memo', { id: memo.id })
    expect(trashed.data).toMatchObject({ trashed: true, trashPath: '보관/옛 메모.md' })
    expect(await readFile(join(root, 'memos/.trash/보관/옛 메모.md'), 'utf8')).toContain('본문')
    expect(notifyRemoved).toHaveBeenCalledWith(memo.id)
    expect((await call('list_memos')).data.memos).toEqual([])
  })

  it('이미지 올리기 링크 — 있는 메모만, 올리는 명령과 한도를 같이 준다', async () => {
    const memo = (await call('create_memo', { title: '여행', content: '동선\n' })).data
    const link = await call('create_image_upload', { id: memo.id })
    expect(link.data).toMatchObject({
      url: `http://memo.test/mcp/uploads/t-${memo.id}`,
      expiresAt: '2026-10-16T01:10:00.000Z',
      command: `curl -sS -T <파일> 'http://memo.test/mcp/uploads/t-${memo.id}'`,
      maxPixels: 2048,
      maxBytes: 10 * 1024 * 1024,
    })
    expect(createImageUpload).toHaveBeenCalledWith(memo.id)
    expect(log).toHaveBeenCalledWith(expect.stringContaining('[mcp] create_image_upload'))

    const missing = await call('create_image_upload', { id: '01NOTEXIST0000000000000000' })
    expect(missing.isError).toBe(true)
    expect(createImageUpload).toHaveBeenCalledTimes(1)
  })

  it('이미지 내려받기 링크 — 단건·전체·원본·링크 입력을 지원하고 미참조·경로 이탈은 거절한다', async () => {
    await call('create_folder', { name: '블로그' })
    const memo = (await call('create_memo', { folder: '블로그', title: '포스트 초안', content: '초기 본문\n' })).data
    const first = await store.saveImage(memo.id, PNG_1X1, JPG_ORIG)
    const second = await store.saveImage(memo.id, PNG_1X1)
    const unreferenced = await store.saveImage(memo.id, PNG_1X1)

    const current = (await call('read_memo', { id: memo.id })).data
    await call('update_memo', {
      id: memo.id,
      version: current.version,
      content: `첫 번째 ![one](${first.src})\n\n<img src="${second.src}" alt="two" width="400">\n`,
    })

    // src 생략 시 본문이 참조하는 모든 이미지 링크를 한 번에 발급 (미참조 이미지는 제외)
    const all = await call('create_image_download', { id: `https://memo.test/m/${memo.id}` })
    expect(all.isError, all.text).toBe(false)
    expect(all.data.memoId).toBe(memo.id)
    expect(all.data.original).toBe(false)
    expect(all.data.images).toHaveLength(2)
    expect(all.data.images.map((item: { src: string }) => item.src)).toEqual([first.src, second.src])
    expect(all.data.images[0]).toMatchObject({
      src: first.src,
      path: `블로그/${first.src}`,
      contentType: 'image/png',
      size: PNG_1X1.byteLength,
      original: false,
      expiresAt: '2026-10-16T01:20:00.000Z',
    })
    expect((await store.get(memo.id)).public).toBe(false)
    expect(logTool).toHaveBeenCalledWith(expect.objectContaining({
      tool: 'create_image_download',
      mode: 'read',
      memoId: memo.id,
      count: 2,
      original: false,
    }))

    // 단건 src + original: true
    createImageDownload.mockClear()
    const orig = await call('create_image_download', { id: memo.id, src: first.src, original: true })
    expect(orig.isError, orig.text).toBe(false)
    expect(orig.data.images).toHaveLength(1)
    expect(orig.data.images[0]).toMatchObject({
      src: first.src,
      contentType: 'image/jpeg',
      size: JPG_ORIG.byteLength,
      original: true,
    })
    expect(createImageDownload).toHaveBeenCalledWith({
      memoId: memo.id,
      relPath: `블로그/${first.src}`,
      original: true,
    })

    // 미참조 이미지·경로 이탈·존재하지 않는 메모는 모두 거절
    createImageDownload.mockClear()
    for (const badSrc of [
      unreferenced.src,
      `../${unreferenced.src}`,
      `assets/../../블로그/${first.src}`,
      `..\\${first.src}`,
      `${first.src}\0.png`,
      '/etc/passwd',
    ]) {
      const denied = await call('create_image_download', { id: memo.id, src: badSrc })
      expect(denied.isError, `should reject ${badSrc}`).toBe(true)
    }
    expect((await call('create_image_download', { id: '01NOTEXIST0000000000000000' })).isError).toBe(true)
    expect(createImageDownload).not.toHaveBeenCalled()

    // 이미지가 없는 메모는 빈 목록 반환
    const emptyMemo = (await call('create_memo', { title: '글만 있음', content: '본문' })).data
    const empty = await call('create_image_download', { id: emptyMemo.id })
    expect(empty.isError).toBe(false)
    expect(empty.data.images).toEqual([])
  })

  it('링크를 만들 수 없는 곳에서는 이미지 도구를 두지 않는다', async () => {
    const server = buildMcpServer({ store })
    const [a, b] = InMemoryTransport.createLinkedPair()
    const bare = new Client({ name: 'bare', version: '1' })
    await Promise.all([server.connect(a), bare.connect(b)])
    const names = (await bare.listTools()).tools.map((t) => t.name)
    expect(names).not.toContain('create_image_upload')
    expect(names).not.toContain('create_image_download')
    await bare.close()
  })

  it('목록 — 폴더로 거른다', async () => {
    await call('create_folder', { name: '업무' })
    await call('create_folder', { parent: '업무', name: '회의' })
    await call('create_memo', { folder: '업무/회의', title: 'A' })
    await call('create_memo', { title: 'B' })
    const work = (await call('list_memos', { folder: '업무' })).data
    expect(work.folders).toEqual(['업무', '업무/회의'])
    expect(work.memos.map((m: { title: string }) => m.title)).toEqual(['A'])
  })
})
