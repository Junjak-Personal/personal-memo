import * as fsPromises from 'node:fs/promises'
import { mkdir, mkdtemp, readFile, rm, symlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { insideRoot } from './paths'
import { DEFAULT_SCAN_TTL_MS, MemoIndex } from './scan'
import { MemoStore } from './store'

vi.mock('node:fs/promises', { spy: true })

let root: string
let memosDir: string
let now: number
let store: MemoStore

const input = (title: string, content = '본문') => ({ title, content, date: null, dateEnd: null })

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'memo-scan-'))
  memosDir = join(root, 'memos')
  await mkdir(memosDir)
  now = 1_000_000
  store = new MemoStore(memosDir, { scanTtlMs: DEFAULT_SCAN_TTL_MS, now: () => now })
  await store.init()
})

afterEach(async () => {
  vi.restoreAllMocks()
  await rm(root, { recursive: true, force: true })
})

describe('MemoIndex 코얼레싱·TTL·force·dirty·.trash 격리', () => {
  it('동시 도착 읽기 버스트는 진행 중인 단일 스캔 Promise 를 공유(코얼레싱)한다', async () => {
    await store.createFolder('', '업무')
    const memo = await store.create({ ...input('회의', '핵심 키워드'), folder: '업무' })
    await store.setPublic(memo.id, true)

    // 새 스토어로 초기 스캔 시 동시 읽기 버스트 발생
    const fresh = new MemoStore(memosDir, { scanTtlMs: DEFAULT_SCAN_TTL_MS, now: () => now })
    const readdirSpy = vi.mocked(fsPromises.readdir)
    readdirSpy.mockClear()

    const [tree, opened, hits, pub, nav] = await Promise.all([
      fresh.tree(),
      fresh.get(memo.id),
      fresh.search('핵심'),
      fresh.publicMemo(memo.id),
      fresh.navigationMemos(),
    ])

    expect(tree.memos).toHaveLength(1)
    expect(opened.id).toBe(memo.id)
    expect(hits).toHaveLength(1)
    expect(pub.title).toBe('회의')
    expect(nav).toHaveLength(1)

    // 루트(memosDir)와 하위 폴더('업무') 각각 1회씩만 readdir (5개 동시 요청이 1회 스캔을 공유)
    const rootReads = readdirSpy.mock.calls.filter(([dir]) => String(dir) === memosDir)
    expect(rootReads).toHaveLength(1)
  })

  it('TTL 내 연속 읽기는 중복 스캔을 생략하고, TTL 만료·force·앱 쓰기는 즉시 반영한다', async () => {
    const memo = await store.create({ ...input('초기', '첫 내용'), folder: '' })
    await store.tree()

    const readdirSpy = vi.mocked(fsPromises.readdir)
    readdirSpy.mockClear()
    // TTL 내 연속 읽기 — 디스크 재스캔 0회
    await store.tree()
    await store.search('첫 내용')
    await store.get(memo.id)
    expect(readdirSpy).not.toHaveBeenCalled()

    // 앱 내부 쓰기(update / setPublic / createFolder / setOrder)는 TTL 내에서도 즉시 반영
    const updated = await store.update(memo.id, { ...input('바뀜', '새 본문'), baseVersion: memo.version })
    await store.setPublic(updated.id, true)
    await store.createFolder('', '프로젝트')
    await store.setOrder('', { folders: ['프로젝트'] })
    expect((await store.tree()).memos[0]).toMatchObject({ title: '바뀜', public: true })
    expect((await store.tree()).folders.map((f) => f.name)).toEqual(['프로젝트'])
    expect((await store.tree()).orders['']).toEqual({ folders: ['프로젝트'], memos: [] })
    expect((await store.search('새 본문')).map((h) => h.id)).toEqual([updated.id])
    expect(await store.publicMemo(updated.id)).toMatchObject({ title: '바뀜', content: '새 본문\n' })

    // 외부 편집: TTL 내 일반 tree()는 캐시 유지, update()는 force 스캔으로 충돌 감지, rescan({ force: true }) 즉시 반영
    const raw = await readFile(join(memosDir, updated.path), 'utf8')
    await writeFile(join(memosDir, updated.path), raw.replace('새 본문', '외부 편집'))
    const later = new Date(Date.now() + 5000)
    await utimes(join(memosDir, updated.path), later, later)

    // 쓰기 충돌 검사는 TTL 안에서도 force 스캔으로 외부 편집을 즉시 잡아낸다
    await expect(store.update(updated.id, { ...input('바뀜', '덮어쓰기'), baseVersion: updated.version })).rejects.toMatchObject({ code: 'conflict' })

    // 외부 파일 추가 후 TTL 내엔 미반영, rescan({ force: true }) 또는 TTL 만료 시 반영
    await writeFile(join(memosDir, '외부추가.md'), '---\ntitle: 외부추가\n---\n\n본문\n')
    expect((await store.tree()).memos.some((m) => m.path === '외부추가.md')).toBe(false)
    await store.rescan({ force: true })
    expect((await store.tree()).memos.some((m) => m.path === '외부추가.md')).toBe(true)

    await writeFile(join(memosDir, '만료후.md'), '---\ntitle: 만료후\n---\n\n본문\n')
    expect((await store.tree()).memos.some((m) => m.path === '만료후.md')).toBe(false)
    now += DEFAULT_SCAN_TTL_MS + 1
    expect((await store.tree()).memos.some((m) => m.path === '만료후.md')).toBe(true)
  })

  it('변경 파일이 없는 재스캔은 dirty=false 로 active Map 과 ID 재구축을 생략한다', async () => {
    await store.create({ ...input('변화없음'), folder: '' })
    const index = new MemoIndex(memosDir, { scanTtlMs: 0 })
    await index.rescanActive()
    const firstMap = index.active
    const firstEntry = firstMap.get('변화없음.md')!

    await index.rescanActive({ force: true })
    expect(index.active).toBe(firstMap)
    expect(index.active.get('변화없음.md')).toBe(firstEntry)

    // 파일 수정 후에는 dirty=true 로 새 Map 과 새 IndexEntry 를 생성한다
    const raw = await readFile(join(memosDir, '변화없음.md'), 'utf8')
    await writeFile(join(memosDir, '변화없음.md'), `${raw}추가 줄\n`)
    const later = new Date(Date.now() + 5000)
    await utimes(join(memosDir, '변화없음.md'), later, later)
    await index.rescanActive({ force: true })
    expect(index.active).not.toBe(firstMap)
    expect(index.active.get('변화없음.md')).not.toBe(firstEntry)
  })

  it('일반 읽기·쓰기 경로는 .trash/ 디렉터리를 스캔하지 않는다', async () => {
    const kept = await store.create({ ...input('활성', '검색어'), folder: '' })
    const trashed = await store.create({ ...input('버림'), folder: '' })
    await store.setPublic(kept.id, true)
    await store.remove(trashed.id)

    now += DEFAULT_SCAN_TTL_MS + 1
    const readdirSpy = vi.mocked(fsPromises.readdir)
    readdirSpy.mockClear()

    await store.tree()
    now += DEFAULT_SCAN_TTL_MS + 1
    await store.get(kept.id)
    now += DEFAULT_SCAN_TTL_MS + 1
    await store.search('검색어')
    now += DEFAULT_SCAN_TTL_MS + 1
    await store.publicMemo(kept.id)
    now += DEFAULT_SCAN_TTL_MS + 1
    await store.navigationMemos()
    now += DEFAULT_SCAN_TTL_MS + 1
    await store.update(kept.id, { ...input('활성', '검색어 수정'), baseVersion: kept.version })

    const trashReads = readdirSpy.mock.calls.filter(([dir]) => String(dir).includes('.trash'))
    expect(trashReads).toEqual([])

    // 휴지통 전용 경로는 정상적으로 .trash/ 를 조회한다
    const trash = await store.trashList()
    expect(trash).toHaveLength(1)
    expect(trash[0]!.title).toBe('버림')
  })

  it('search() 소문자 캐시는 메모 수정 뒤 새 내용으로 정확히 갱신된다', async () => {
    const memo = await store.create({ ...input('Alpha Title', 'Hello World'), folder: '' })
    expect((await store.search('alpha')).map((h) => h.id)).toEqual([memo.id])
    expect((await store.search('world')).map((h) => h.id)).toEqual([memo.id])
    expect(await store.search('omega')).toEqual([])

    await store.update(memo.id, { ...input('Omega Title', 'Goodbye Moon'), baseVersion: memo.version })
    expect(await store.search('alpha')).toEqual([])
    expect(await store.search('world')).toEqual([])
    expect((await store.search('omega')).map((h) => h.id)).toEqual([memo.id])
    expect((await store.search('moon')).map((h) => h.id)).toEqual([memo.id])
  })

  it('insideRoot 는 realBase 를 캐시하면서도 경로 탈출과 심볼릭 링크 탈출을 계속 차단한다', async () => {
    const outside = await mkdtemp(join(tmpdir(), 'memo-outside-'))
    try {
      await symlink(outside, join(memosDir, 'escape'))
      // 첫 호출로 realBase 캐시 적재
      const ok = await insideRoot(memosDir, 'a.md')
      expect(ok).toBe(join(memosDir, 'a.md'))

      const realpathSpy = vi.mocked(fsPromises.realpath)
      realpathSpy.mockClear()
      await insideRoot(memosDir, 'b.md')
      // 불변 루트(memosDir) 자체를 realpath 로 다시 풀지 않는다
      const baseCalls = realpathSpy.mock.calls.filter(([p]) => String(p) === memosDir)
      // probe 가 존재하지 않는 b.md 의 부모 memosDir 로 올라가므로 probe 용 1회만 호출되고 base 용 중복 호출은 없다
      expect(baseCalls).toHaveLength(1)

      await expect(insideRoot(memosDir, '../outside.md')).rejects.toMatchObject({ code: 'bad_request' })
      await expect(insideRoot(memosDir, 'escape/secret.md')).rejects.toMatchObject({ code: 'bad_request' })
    } finally {
      await rm(outside, { recursive: true, force: true })
    }
  })

  it('MemoStore 는 동시 읽기와 배타 쓰기를 충돌 없이 처리하고 쓰기 결과를 즉시 반영한다', async () => {
    const memo = await store.create({ ...input('동시성', '초기'), folder: '' })
    await store.setPublic(memo.id, true)

    const [tree1, get1, search1, pub1, updated, tree2, get2] = await Promise.all([
      store.tree(),
      store.get(memo.id),
      store.search('초기'),
      store.publicMemo(memo.id),
      store.update(memo.id, { ...input('동시성', '갱신됨'), baseVersion: memo.version }),
      store.tree(),
      store.get(memo.id),
    ])

    expect(tree1.memos).toHaveLength(1)
    expect(get1.content).toBe('초기\n')
    expect(search1).toHaveLength(1)
    expect(pub1.content).toBe('초기\n')
    expect(updated.content).toBe('갱신됨\n')
    expect(tree2.memos).toHaveLength(1)
    expect(get2.version).toBe(updated.version)
    expect(get2.content).toBe('갱신됨\n')
  })
})
