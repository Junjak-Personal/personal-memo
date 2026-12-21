import { createDraftMetaStore, isDraftChangeDetail, listDrafts } from '~/utils/memo-drafts'
import type { DraftMetaSnapshot, MemoDraftChangeDetail, MemoDraftMeta } from '~/utils/memo-drafts'
import { createMemoRefresh, memoEtags } from '~/utils/memo-refresh'
import type { MemoRefreshState } from '~/utils/memo-refresh'
import { screenScope } from '~/utils/last-screen'

const controllers = new WeakMap<object, ReturnType<typeof createMemoRefresh>>()
const draftStores = new WeakMap<object, ReturnType<typeof createDraftMetaStore>>()

export function useMemoSync() {
  const app = useNuxtApp()
  const { session } = useUserSession()
  const tree = useMemoTree()
  const active = useActiveMemo()
  const state = useState<MemoRefreshState>('memo-sync-state', () => ({ status: 'idle', refreshedAt: null }))
  const online = useState('memo-online', () => typeof navigator === 'undefined' || navigator.onLine !== false)
  const pendingDrafts = useState('memo-pending-drafts', () => 0)
  const conflicts = useState('memo-conflict-drafts', () => 0)
  const pendingItems = useState<MemoDraftMeta[]>('memo-pending-items', () => [])
  let controller = controllers.get(app)
  if (!controller) {
    controller = createMemoRefresh({
      scope: () => screenScope(session.value),
      online: () => online.value,
      visible: () => document.visibilityState === 'visible',
      refreshTree: tree.refresh,
      refreshActive: active.refresh,
      setState: value => { state.value = value },
      message: error => apiMessage(error, '새로고침하지 못했습니다. 다시 시도하세요.'),
    })
    controllers.set(app, controller)
  }
  let draftStore = draftStores.get(app)
  if (!draftStore) {
    draftStore = createDraftMetaStore(listDrafts)
    draftStores.set(app, draftStore)
  }
  function commitDraftSnapshot(snapshot: DraftMetaSnapshot) {
    pendingDrafts.value = snapshot.pendingDrafts
    conflicts.value = snapshot.conflicts
    pendingItems.value = snapshot.pendingItems
  }
  function updateDrafts(detail?: MemoDraftChangeDetail) {
    commitDraftSnapshot(detail ? draftStore!.apply(detail) : draftStore!.sync())
  }
  function ensureDrafts() {
    if (!draftStore!.isHydrated()) commitDraftSnapshot(draftStore!.sync())
  }
  function handleDraftEvent(event: Event) {
    const detail = 'detail' in event ? (event as CustomEvent<unknown>).detail : undefined
    updateDrafts(isDraftChangeDetail(detail) ? detail : { kind: 'sync' })
  }
  function reset() {
    memoEtags.clear()
    controller!.reset()
  }
  return { state, online, pendingDrafts, pendingItems, conflicts, refresh: controller.refresh, reset, updateDrafts, ensureDrafts, handleDraftEvent }
}
