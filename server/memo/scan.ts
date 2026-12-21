/**
 * 메모리 인덱스와 stat 재스캔 (설계문서 §5).
 *
 * 파일 감시는 쓰지 않는다. 단일 병렬 패스로 디렉터리 트리·`.md`·`.public.json`·`.order.json` 존재 여부를
 * 한 번에 수집하고, 동시 도착 읽기 요청은 진행 중인 스캔을 공유(코얼레싱)하며 단기 TTL 내 중복 스캔을 막는다.
 * 앱 내부 쓰기 후에는 `refresh()` 로 즉시 반영하고, 쓰기 충돌 검사 등은 `force` 스캔을 사용한다.
 */
import type { Dirent, Stats } from 'node:fs'
import { readdir, readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { FolderNode, MemoMeta } from '../../shared/types/memo'
import { isDateString } from '../../shared/utils/memo-date'
import { isUlid } from '../../shared/utils/ulid'
import { mapLimit, Semaphore } from './concurrency'
import { type MemoFields, parseMemo } from './file'
import { FOLDER_PUBLIC_FILE, FolderPublicIndex } from './folder-public'
import { ORDER_FILE } from './order'
import { ASSETS_DIR, TRASH_DIR, folderOf, joinRel } from './paths'

export const DEFAULT_SCAN_TTL_MS = 500
export const SCAN_CONCURRENCY = 12

export interface IndexEntry {
  /** `memos/` 기준 경로. 휴지통 항목은 `.trash/` 를 뗀 «원래» 경로 */
  path: string
  mtimeMs: number
  size: number
  fields: MemoFields
  body: string
  unreadable: boolean
}

export interface ScannedFolder {
  path: string
  name: string
  children: ScannedFolder[]
  hasPublicFile: boolean
  publicEntryInvalid: boolean
  hasOrderFile: boolean
}

export interface ActiveTreeScan {
  files: string[]
  folders: ScannedFolder[]
  allFolders: ScannedFolder[]
  orderDirs: Set<string>
}

export interface MemoIndexOptions {
  scanTtlMs?: number
  now?: () => number
}

export interface RescanOptions {
  force?: boolean
}

const NO_FIELDS: MemoFields = { id: null, title: null, created: null, updated: null, date: null, dateEnd: null, tags: [], done: null, priority: 'medium', public: false }

/** `.md` 파일의 상대경로들. 점으로 시작하는 것(휴지통·임시 파일)·`assets`·심볼릭 링크는 건너뛴다 */
export async function walkMarkdown(dir: string, prefix = ''): Promise<string[]> {
  const sem = new Semaphore(SCAN_CONCURRENCY)
  const walk = async (currentDir: string, currentPrefix: string): Promise<string[]> => {
    let entries: Dirent[]
    try {
      entries = await sem.run(() => readdir(currentDir, { withFileTypes: true }))
    } catch {
      return []
    }
    const files: string[] = []
    const subdirs: Array<{ abs: string; rel: string }> = []
    for (const e of entries) {
      if (e.name.startsWith('.') || e.isSymbolicLink()) continue
      const rel = currentPrefix ? `${currentPrefix}/${e.name}` : e.name
      if (e.isDirectory()) {
        if (e.name !== ASSETS_DIR) subdirs.push({ abs: join(currentDir, e.name), rel })
      } else if (e.isFile() && e.name.endsWith('.md')) {
        files.push(rel)
      }
    }
    if (!subdirs.length) return files
    const nested = await Promise.all(subdirs.map((sub) => walk(sub.abs, sub.rel)))
    for (const list of nested) files.push(...list)
    return files
  }
  return walk(dir, prefix)
}

/**
 * 단일 병렬 패스로 활성 트리의 `.md`, 하위 폴더 구조, `.public.json`, `.order.json` 존재 여부를 수집한다.
 * 세마포어는 `readdir` 호출 구간에만 잡아 중첩 깊이에서 교착이 생기지 않게 한다.
 */
export async function scanActiveTree(root: string): Promise<ActiveTreeScan> {
  const sem = new Semaphore(SCAN_CONCURRENCY)

  interface WalkNode {
    files: string[]
    children: ScannedFolder[]
    hasPublicFile: boolean
    publicEntryInvalid: boolean
    hasOrderFile: boolean
  }

  const walk = async (dir: string, prefix: string): Promise<WalkNode> => {
    let entries: Dirent[]
    try {
      entries = await sem.run(() => readdir(dir, { withFileTypes: true }))
    } catch {
      return { files: [], children: [], hasPublicFile: false, publicEntryInvalid: false, hasOrderFile: false }
    }

    const files: string[] = []
    const childNames: string[] = []
    let hasPublicFile = false
    let publicEntryInvalid = false
    let hasOrderFile = false

    for (const e of entries) {
      if (e.name === FOLDER_PUBLIC_FILE) {
        hasPublicFile = true
        if (e.isSymbolicLink() || !e.isFile()) publicEntryInvalid = true
        continue
      }
      if (e.name === ORDER_FILE) {
        if (!e.isSymbolicLink() && e.isFile()) hasOrderFile = true
        continue
      }
      if (e.name.startsWith('.') || e.isSymbolicLink()) continue
      if (e.isDirectory()) {
        if (e.name !== ASSETS_DIR) childNames.push(e.name)
      } else if (e.isFile() && e.name.endsWith('.md')) {
        files.push(prefix ? `${prefix}/${e.name}` : e.name)
      }
    }

    childNames.sort((a, b) => a.localeCompare(b, 'ko'))
    const children = await Promise.all(
      childNames.map(async (name) => {
        const path = joinRel(prefix, name)
        const sub = await walk(join(dir, name), path)
        return {
          folder: {
            path,
            name,
            children: sub.children,
            hasPublicFile: sub.hasPublicFile,
            publicEntryInvalid: sub.publicEntryInvalid,
            hasOrderFile: sub.hasOrderFile,
          } satisfies ScannedFolder,
          files: sub.files,
        }
      }),
    )

    const childFolders: ScannedFolder[] = []
    for (const item of children) {
      childFolders.push(item.folder)
      files.push(...item.files)
    }

    return { files, children: childFolders, hasPublicFile, publicEntryInvalid, hasOrderFile }
  }

  const rootNode = await walk(root, '')
  const allFolders: ScannedFolder[] = []
  const orderDirs = new Set<string>()
  if (rootNode.hasOrderFile) orderDirs.add('')

  const flatten = (nodes: readonly ScannedFolder[]) => {
    for (const node of nodes) {
      allFolders.push(node)
      if (node.hasOrderFile) orderDirs.add(node.path)
      flatten(node.children)
    }
  }
  flatten(rootNode.children)

  return { files: rootNode.files, folders: rootNode.children, allFolders, orderDirs }
}

function entryFrom(path: string, raw: string, s: Stats): IndexEntry {
  const parsed = parseMemo(raw)
  return parsed.ok
    ? { path, mtimeMs: s.mtimeMs, size: s.size, fields: parsed.fields, body: parsed.body, unreadable: false }
    : { path, mtimeMs: s.mtimeMs, size: s.size, fields: NO_FIELDS, body: parsed.body, unreadable: true }
}

export class MemoIndex {
  /** 활성 메모. key = 상대경로 */
  active = new Map<string, IndexEntry>()
  /** 휴지통. key = `.trash` 기준 상대경로 */
  trash = new Map<string, IndexEntry>()
  private idToPath = new Map<string, string>()
  readonly publication: FolderPublicIndex

  private folders: ScannedFolder[] = []
  private allFolders: ScannedFolder[] = []
  orderDirs = new Set<string>()

  private readonly scanTtlMs: number
  private readonly now: () => number
  private activeScannedAt = 0
  private trashScannedAt = 0
  private activeScanInFlight: Promise<void> | null = null
  private trashScanInFlight: Promise<void> | null = null

  constructor(private readonly root: string, options?: MemoIndexOptions) {
    this.publication = new FolderPublicIndex(root)
    this.scanTtlMs = options?.scanTtlMs ?? DEFAULT_SCAN_TTL_MS
    this.now = options?.now ?? (() => Date.now())
  }

  async rescan(options?: RescanOptions): Promise<void> {
    await Promise.all([this.rescanActive(options), this.rescanTrash(options)])
  }

  async rescanActive(options?: RescanOptions): Promise<void> {
    const force = options?.force ?? false
    if (!force) {
      if (this.activeScanInFlight) return this.activeScanInFlight
      if (this.activeScannedAt > 0 && this.scanTtlMs > 0 && this.now() - this.activeScannedAt < this.scanTtlMs) {
        return
      }
    } else if (this.activeScanInFlight) {
      await this.activeScanInFlight.catch(() => undefined)
    }

    const run = this.performActiveScan().finally(() => {
      if (this.activeScanInFlight === run) this.activeScanInFlight = null
    })
    this.activeScanInFlight = run
    return run
  }

  /** 활성 ID만 필요한 경로도 단일 병렬 활성 스캔과 코얼레싱·TTL을 공유한다. `.trash/` 는 스캔하지 않는다. */
  rescanIds(options?: RescanOptions): Promise<void> {
    return this.rescanActive(options)
  }

  async rescanTrash(options?: RescanOptions): Promise<void> {
    const force = options?.force ?? false
    if (!force) {
      if (this.trashScanInFlight) return this.trashScanInFlight
      if (this.trashScannedAt > 0 && this.scanTtlMs > 0 && this.now() - this.trashScannedAt < this.scanTtlMs) {
        return
      }
    } else if (this.trashScanInFlight) {
      await this.trashScanInFlight.catch(() => undefined)
    }

    const run = this.performTrashScan().finally(() => {
      if (this.trashScanInFlight === run) this.trashScanInFlight = null
    })
    this.trashScanInFlight = run
    return run
  }

  invalidateScan() {
    this.activeScannedAt = 0
    this.trashScannedAt = 0
  }

  private async performActiveScan() {
    const scanned = await scanActiveTree(this.root)
    const [{ nextMap, dirty }, nextPublication] = await Promise.all([
      this.syncFiles(this.root, scanned.files, this.active),
      this.publication.buildFromScan(scanned.allFolders),
    ])

    // 동시 읽기 요청이 반쪽 상태를 보지 않도록 스냅샷을 한 틱에 원자적으로 교체한다.
    if (dirty) {
      this.idToPath = this.buildIdMap(nextMap)
      this.active = nextMap
    }
    this.publication.commit(nextPublication)
    this.folders = scanned.folders
    this.allFolders = scanned.allFolders
    this.orderDirs = scanned.orderDirs
    this.activeScannedAt = this.now()
  }

  private async performTrashScan() {
    const trashRoot = join(this.root, TRASH_DIR)
    const files = await walkMarkdown(trashRoot)
    const { nextMap, dirty } = await this.syncFiles(trashRoot, files, this.trash)
    if (dirty) this.trash = nextMap
    this.trashScannedAt = this.now()
  }

  /** 앱이 방금 쓰거나 옮긴 파일 하나를 바로 반영한다. 없어졌으면 뺀다 */
  async refresh(rel: string, where: 'active' | 'trash' = 'active') {
    const abs = where === 'active' ? join(this.root, rel) : join(this.root, TRASH_DIR, rel)
    let nextEntry: IndexEntry | null = null
    try {
      const s = await stat(abs)
      nextEntry = entryFrom(rel, await readFile(abs, 'utf8'), s)
    } catch {
      nextEntry = null
    }

    if (where === 'trash') {
      if (nextEntry) this.trash.set(rel, nextEntry)
      else this.trash.delete(rel)
      return
    }

    const prev = this.active.get(rel)
    if (!prev && !nextEntry) return
    if (nextEntry) this.active.set(rel, nextEntry)
    else this.active.delete(rel)

    // 같은 경로의 기존 메모가 동일한 id 를 유지하면 전체 idToPath 재구축·정렬을 생략한다.
    if (!prev || !nextEntry || prev.fields.id !== nextEntry.fields.id) {
      this.idToPath = this.buildIdMap(this.active)
    }
  }

  clearTrash() {
    this.trash = new Map()
    this.trashScannedAt = this.now()
  }

  removeTrash(rels: Iterable<string>) {
    for (const rel of rels) this.trash.delete(rel)
  }

  markOrderFile(folder: string, present: boolean) {
    if (present) this.orderDirs.add(folder)
    else this.orderDirs.delete(folder)
  }

  /** 앱 내부 폴더 생성을 스캔 캐시에 즉시 반영한다. */
  onFolderCreated(path: string) {
    if (!path || this.activeScannedAt === 0) return
    const segments = path.split('/')
    let list = this.folders
    let prefix = ''
    for (const name of segments) {
      const current = joinRel(prefix, name)
      let node = list.find((n) => n.path === current)
      if (!node) {
        node = { path: current, name, children: [], hasPublicFile: false, publicEntryInvalid: false, hasOrderFile: false }
        list.push(node)
        list.sort((a, b) => a.name.localeCompare(b.name, 'ko'))
        this.publication.addInheritedFolder(current, name)
      }
      list = node.children
      prefix = current
    }
    this.rebuildAllFolders()
  }

  /** 앱 내부 폴더 삭제를 스캔 캐시와 공개 인덱스에 즉시 반영한다. */
  async onFolderDeleted(path: string) {
    if (!path || this.activeScannedAt === 0) return
    const prefix = `${path}/`
    const prune = (nodes: ScannedFolder[]): ScannedFolder[] =>
      nodes
        .filter((n) => n.path !== path && !n.path.startsWith(prefix))
        .map((n) => ({ ...n, children: prune(n.children) }))
    this.folders = prune(this.folders)
    for (const dir of [...this.orderDirs]) {
      if (dir === path || dir.startsWith(prefix)) this.orderDirs.delete(dir)
    }
    this.rebuildAllFolders()
    this.publication.commit(await this.publication.buildFromScan(this.allFolders))
  }

  /** `setFolderPublic` 이 `.public.json` 을 쓴 직후 전체 재스캔 없이 공개 인덱스만 갱신한다. */
  async onFolderPublicWritten(path: string) {
    const target = this.allFolders.find((f) => f.path === path)
    if (target) {
      target.hasPublicFile = true
      target.publicEntryInvalid = false
    }
    this.publication.commit(await this.publication.buildFromScan(this.allFolders))
  }

  folderNodes(): FolderNode[] {
    const toNode = (node: ScannedFolder): FolderNode => ({
      path: node.path,
      name: node.name,
      children: node.children.map(toNode),
      ...this.publication.fields(node.path),
    })
    return this.folders.map(toNode)
  }

  folderNode(path: string): FolderNode | null {
    const found = this.allFolders.find((f) => f.path === path)
    if (!found) return null
    const toNode = (node: ScannedFolder): FolderNode => ({
      path: node.path,
      name: node.name,
      children: node.children.map(toNode),
      ...this.publication.fields(node.path),
    })
    return toNode(found)
  }

  private rebuildAllFolders() {
    const out: ScannedFolder[] = []
    const flatten = (nodes: readonly ScannedFolder[]) => {
      for (const node of nodes) {
        out.push(node)
        flatten(node.children)
      }
    }
    flatten(this.folders)
    this.allFolders = out
  }

  private async syncFiles(dir: string, files: string[], current: Map<string, IndexEntry>): Promise<{ nextMap: Map<string, IndexEntry>; dirty: boolean }> {
    const seen = new Set(files)
    const updates = new Map<string, IndexEntry>()
    const missing = new Set<string>()
    let dirty = false

    await mapLimit(files, SCAN_CONCURRENCY, async (rel) => {
      const abs = join(dir, rel)
      try {
        const s = await stat(abs)
        const prev = current.get(rel)
        if (prev && prev.mtimeMs === s.mtimeMs && prev.size === s.size) return
        const raw = await readFile(abs, 'utf8')
        updates.set(rel, entryFrom(rel, raw, s))
        dirty = true
      } catch {
        // 스캔 도중 사라진 파일
        missing.add(rel)
      }
    })

    for (const rel of missing) seen.delete(rel)

    if (!dirty) {
      for (const key of current.keys()) {
        if (!seen.has(key)) {
          dirty = true
          break
        }
      }
    }

    if (!dirty) return { nextMap: current, dirty: false }

    const nextMap = new Map<string, IndexEntry>()
    for (const [key, entry] of current) {
      if (seen.has(key)) nextMap.set(key, entry)
    }
    for (const [key, entry] of updates) {
      nextMap.set(key, entry)
    }
    return { nextMap, dirty: true }
  }

  /**
   * id → 경로. 같은 id 를 가진 파일이 둘이면(밖에서 cp 로 복사) 하나만 그 id 를 갖고,
   * 나머지는 경로 id(`p:`)로 다룬다. 앱에서 저장하는 순간 새 id 를 받는다.
   *
   * 🔴 누가 id 를 갖는지를 경로 순서로 정하면 안 된다. `원본 사본.md` 가 `원본.md` 보다 앞서 정렬돼
   *    복사본이 원본의 id 를 빼앗고, 원본의 주소와 구글 일정 연결이 복사본으로 넘어간다 (테스트로 잡았다).
   *    그래서 이미 그 id 를 갖고 있던 파일이 계속 갖는다. 처음 보는 경우엔 mtime 이 오래된 쪽이 갖는다 —
   *    복사본은 보통 복사한 시각을 mtime 으로 갖는다.
   */
  private buildIdMap(active: Map<string, IndexEntry>): Map<string, string> {
    const next = new Map<string, string>()
    for (const [id, rel] of this.idToPath) {
      if (active.get(rel)?.fields.id === id) next.set(id, rel)
    }
    const rest = [...active.values()].sort((a, b) => a.mtimeMs - b.mtimeMs || a.path.localeCompare(b.path))
    for (const entry of rest) {
      const id = entry.fields.id
      if (id && isUlid(id) && !next.has(id)) next.set(id, entry.path)
    }
    return next
  }

  idOf(entry: IndexEntry) {
    const id = entry.fields.id
    return id && this.idToPath.get(id) === entry.path ? id : `p:${entry.path}`
  }

  pathOf(id: string) {
    if (id.startsWith('p:')) {
      const rel = id.slice(2)
      const entry = this.active.get(rel)
      return entry && this.idOf(entry) === id ? rel : null
    }
    return this.idToPath.get(id) ?? null
  }

  publicIdOf(entry: IndexEntry) { return this.publication.memoId(entry.path, this.idOf(entry)) }

  meta(entry: IndexEntry): MemoMeta {
    const { fields } = entry
    const fileTitle = entry.path.slice(entry.path.lastIndexOf('/') + 1).replace(/\.md$/, '')
    const date = fields.date && isDateString(fields.date) ? fields.date : null
    const dateEnd = date && fields.dateEnd && isDateString(fields.dateEnd) && fields.dateEnd > date ? fields.dateEnd : null
    const inherited = this.active.get(entry.path) === entry && this.publication.folders.get(folderOf(entry.path))?.public === true
    const id = this.idOf(entry)
    const isPublic = fields.public || inherited
    return {
      id,
      path: entry.path,
      folder: folderOf(entry.path),
      title: fields.title ?? fileTitle,
      created: fields.created,
      updated: fields.updated,
      date,
      dateEnd,
      tags: fields.tags,
      done: fields.done,
      priority: fields.priority,
      public: isPublic,
      ...(inherited ? { publicInherited: true, publicDirect: fields.public, publicId: this.publication.memoId(entry.path, id) } : {}),
      unreadable: entry.unreadable,
    }
  }
}
