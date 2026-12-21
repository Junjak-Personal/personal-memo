import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { open, readdir } from 'node:fs/promises'
import { basename } from 'node:path'
import type { FolderNode } from '../../shared/types/memo'
import { isUlid } from '../../shared/utils/ulid'
import { mapLimit } from './concurrency'
import { ASSETS_DIR, folderOf, insideRoot, joinRel } from './paths'

export const FOLDER_PUBLIC_FILE = '.public.json'
const MAX_METADATA_BYTES = 4096
const PUBLIC_READ_CONCURRENCY = 12

export interface FolderPublication {
  path: string
  name: string
  id: string
  direct: boolean
  inherited: boolean
  public: boolean
  metadata: boolean
  metadataId: string | null
  scopeId: string | null
  scopePath: string | null
}

export interface PublicFolderScanTarget {
  path: string
  name: string
  hasPublicFile: boolean
  publicEntryInvalid: boolean
}

type Metadata = { state: 'missing' } | { state: 'invalid' } | { state: 'valid'; id: string; public: boolean }

/** 경로를 공개 응답에 싣지 않으면서, 읽기 요청으로 원문 파일을 고치지 않는 식별자다. */
export function opaquePublicId(kind: 'folder' | 'memo', scopeId: string, path: string) {
  return `${kind === 'folder' ? 'f' : 'm'}-${createHash('sha256').update(`${kind}:${scopeId}:${path}`).digest('hex')}`
}

function parseMetadata(raw: string): Metadata {
  let data: unknown
  try { data = JSON.parse(raw) } catch { return { state: 'invalid' } }
  if (typeof data !== 'object' || data === null || Array.isArray(data)) return { state: 'invalid' }
  if (!('id' in data) || typeof data.id !== 'string' || !isUlid(data.id) || !('public' in data) || typeof data.public !== 'boolean') return { state: 'invalid' }
  return { state: 'valid', id: data.id, public: data.public }
}

/** 폴더와 함께 이동하는 숨김 메타. 심볼릭 링크·손상 파일은 공개 권한으로 인정하지 않는다. */
async function readMetadata(root: string, path: string): Promise<Metadata> {
  let file
  try {
    const abs = await insideRoot(root, joinRel(path, FOLDER_PUBLIC_FILE))
    file = await open(abs, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  } catch (error) {
    return error instanceof Error && 'code' in error && error.code === 'ENOENT' ? { state: 'missing' } : { state: 'invalid' }
  }
  try {
    const info = await file.stat()
    if (!info.isFile() || info.size > MAX_METADATA_BYTES) return { state: 'invalid' }
    const bytes = Buffer.alloc(MAX_METADATA_BYTES + 1)
    const { bytesRead } = await file.read(bytes, 0, bytes.length, 0)
    return bytesRead > MAX_METADATA_BYTES ? { state: 'invalid' } : parseMetadata(bytes.toString('utf8', 0, bytesRead))
  } catch {
    return { state: 'invalid' }
  } finally { await file.close() }
}

function buildPublication(path: string, name: string, metadata: Metadata, parent: FolderPublication | null): FolderPublication {
  const direct = metadata.state === 'valid' && metadata.public
  // 권한 파일이 손상됐으면 이 하위 트리의 상속도 중단한다. 독립 공개된 손자 폴더는 다시 시작할 수 있다.
  const publicInherited = parent?.public === true && metadata.state !== 'invalid'
  const scopeId = direct && metadata.state === 'valid' ? metadata.id : publicInherited ? parent!.scopeId : null
  const scopePath = direct ? path : publicInherited ? parent!.scopePath : null
  return {
    path,
    name,
    id: metadata.state === 'valid' ? metadata.id : scopeId && scopePath ? opaquePublicId('folder', scopeId, path.slice(scopePath.length + 1)) : '',
    direct,
    inherited: publicInherited,
    public: direct || publicInherited,
    metadata: metadata.state !== 'missing',
    metadataId: metadata.state === 'valid' ? metadata.id : null,
    scopeId,
    scopePath,
  }
}

export class FolderPublicIndex {
  folders = new Map<string, FolderPublication>()

  constructor(private readonly root: string) {}

  /**
   * 단일 패스 디렉터리 스캔 결과(전위 순회: 부모 → 자식 순)를 받아 실제 `.public.json` 이 존재하는 폴더만 읽는다.
   * live `this.folders` 를 await 도중 비우지 않고 완성된 새 Map 을 반환한다.
   */
  async buildFromScan(allFolders: readonly PublicFolderScanTarget[]): Promise<Map<string, FolderPublication>> {
    const rawByPath = new Map<string, Metadata>()
    const toRead: PublicFolderScanTarget[] = []
    for (const folder of allFolders) {
      if (!folder.hasPublicFile) rawByPath.set(folder.path, { state: 'missing' })
      else if (folder.publicEntryInvalid) rawByPath.set(folder.path, { state: 'invalid' })
      else toRead.push(folder)
    }

    const loaded = await mapLimit(toRead, PUBLIC_READ_CONCURRENCY, async (folder) => ({
      path: folder.path,
      metadata: await readMetadata(this.root, folder.path),
    }))
    for (const { path, metadata } of loaded) rawByPath.set(path, metadata)

    // 밖에서 메타를 복사해 같은 공개 ID가 겹치면 두 트리 모두 공개 권한으로 인정하지 않는다.
    const counts = new Map<string, number>()
    for (const metadata of rawByPath.values()) {
      if (metadata.state === 'valid') counts.set(metadata.id, (counts.get(metadata.id) ?? 0) + 1)
    }
    const duplicateIds = new Set<string>()
    for (const [id, count] of counts) {
      if (count > 1) duplicateIds.add(id)
    }

    const next = new Map<string, FolderPublication>()
    for (const folder of allFolders) {
      let metadata = rawByPath.get(folder.path) ?? { state: 'missing' as const }
      if (metadata.state === 'valid' && duplicateIds.has(metadata.id)) metadata = { state: 'invalid' }
      const parent = next.get(folderOf(folder.path)) ?? null
      next.set(folder.path, buildPublication(folder.path, folder.name, metadata, parent))
    }
    return next
  }

  commit(nextFolders: Map<string, FolderPublication>) {
    this.folders = nextFolders
  }

  /** 앱에서 새로 만든 빈 폴더(`.public.json` 없음)를 즉시 상속 반영한다. */
  addInheritedFolder(path: string, name: string) {
    if (this.folders.has(path)) return
    const parent = this.folders.get(folderOf(path)) ?? null
    this.folders.set(path, buildPublication(path, name, { state: 'missing' }, parent))
  }

  async rescan() {
    const allFolders: PublicFolderScanTarget[] = []
    await this.collectFolders('', allFolders)
    this.commit(await this.buildFromScan(allFolders))
  }

  private async collectFolders(path: string, out: PublicFolderScanTarget[]) {
    let entries
    try { entries = await readdir(await insideRoot(this.root, path), { withFileTypes: true }) } catch { return }
    const children = entries
      .filter(entry => entry.isDirectory() && !entry.isSymbolicLink() && !entry.name.startsWith('.') && entry.name !== ASSETS_DIR)
      .map(entry => joinRel(path, entry.name))
    for (const child of children) {
      let childEntries
      try { childEntries = await readdir(await insideRoot(this.root, child), { withFileTypes: true }) } catch { continue }
      const pub = childEntries.find(e => e.name === FOLDER_PUBLIC_FILE)
      out.push({
        path: child,
        name: basename(child),
        hasPublicFile: pub !== undefined,
        publicEntryInvalid: pub !== undefined && (pub.isSymbolicLink() || !pub.isFile()),
      })
      await this.collectFolders(child, out)
    }
  }

  memoId(path: string, id: string) {
    const folder = this.folders.get(folderOf(path))
    if (!id.startsWith('p:') || !folder?.public || !folder.scopeId || !folder.scopePath) return id
    return opaquePublicId('memo', folder.scopeId, path.slice(folder.scopePath.length + 1))
  }

  fields(path: string): Partial<Pick<FolderNode, 'public' | 'publicDirect' | 'publicInherited' | 'publicId'>> {
    const folder = this.folders.get(path)
    if (!folder || (!folder.public && !folder.metadata)) return {}
    return { public: folder.public, publicDirect: folder.direct, publicInherited: folder.inherited, publicId: folder.id }
  }
}
