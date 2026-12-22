export type AppHeaderMode = 'normal' | 'block-move' | 'find'

export type ActiveSaveStatus = 'saved' | 'dirty' | 'saving' | 'error' | 'offline' | 'conflict' | 'format'

export interface ActiveSaveSnapshot {
  status: ActiveSaveStatus
  message?: string
  draftStored: boolean
}

let activeSaveRetry: (() => void) | null = null

export function useAppHeader() {
  const mode = useState<AppHeaderMode>('app-header-mode', () => 'normal')
  const syncSheetOpen = useState<boolean>('memo-sync-sheet-open', () => false)
  const activeSave = useState<ActiveSaveSnapshot | null>('app-active-save', () => null)

  function setMode(next: AppHeaderMode) {
    mode.value = next
  }

  function clearMode(expected: AppHeaderMode) {
    if (mode.value === expected) mode.value = 'normal'
  }

  function openSyncSheet() {
    syncSheetOpen.value = true
  }

  function setActiveSave(snapshot: ActiveSaveSnapshot | null, onRetry?: () => void) {
    activeSave.value = snapshot
    activeSaveRetry = snapshot ? (onRetry ?? null) : null
  }

  function retryActiveSave() {
    activeSaveRetry?.()
  }

  return {
    mode,
    syncSheetOpen,
    activeSave,
    setMode,
    clearMode,
    openSyncSheet,
    setActiveSave,
    retryActiveSave,
  }
}
