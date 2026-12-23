<script setup lang="ts">
const sync = useMemoSync()
const header = useAppHeader()
const { loggedIn } = useUserSession()
const popoverOpen = ref(false)
const drawerOpen = header.syncSheetOpen
const running = computed(() => sync.state.value.status === 'refreshing')
const warning = computed(() => !sync.online.value || sync.pendingDrafts.value > 0 || sync.state.value.status === 'error')
const lastUpdated = computed(() =>
  sync.state.value.refreshedAt
    ? new Intl.DateTimeFormat('ko-KR', { hour: 'numeric', minute: '2-digit', second: '2-digit' }).format(new Date(sync.state.value.refreshedAt))
    : '아직 갱신하지 않음',
)

interface MobileStatusChip {
  icon: string
  label: string
  color: 'neutral' | 'warning' | 'error'
  spin: boolean
}

/** 모바일 헤더 상태 칩 — 정상(온라인+저장 완료+보관 초안 0)에는 숨기고 이상·진행 상태에만 표시한다. */
const mobileChip = computed<MobileStatusChip | null>(() => {
  const save = header.activeSave.value
  if (save?.status === 'error') return { icon: 'i-material-symbols-cloud-off-outline', label: '저장 실패', color: 'error', spin: false }
  if (save?.status === 'conflict') return { icon: 'i-material-symbols-warning-outline', label: '충돌', color: 'warning', spin: false }
  if (save?.status === 'format') return { icon: 'i-material-symbols-warning-outline', label: '저장 보류', color: 'warning', spin: false }
  if (!sync.online.value || save?.status === 'offline') return { icon: 'i-material-symbols-cloud-off-outline', label: '오프라인', color: 'warning', spin: false }
  if (sync.state.value.status === 'error') return { icon: 'i-material-symbols-sync-problem', label: '동기화 오류', color: 'error', spin: false }
  if (sync.pendingDrafts.value > 0) return { icon: 'i-material-symbols-cloud-upload-outline', label: `보관 ${sync.pendingDrafts.value}`, color: 'warning', spin: false }
  if (save?.status === 'saving' || running.value) return { icon: 'i-material-symbols-progress-activity', label: '저장 중', color: 'neutral', spin: true }
  return null
})

const saveSummary = computed(() => {
  const save = header.activeSave.value
  if (!save) return null
  switch (save.status) {
    case 'saved': return { text: '현재 메모 저장됨', tone: 'text-muted' }
    case 'dirty': return { text: '현재 메모 수정 중', tone: 'text-muted' }
    case 'saving': return { text: '현재 메모 저장 중…', tone: 'text-muted' }
    case 'error': return { text: save.message || '현재 메모를 저장하지 못했습니다', tone: 'text-error' }
    case 'offline': return { text: save.draftStored ? '오프라인 — 이 기기에 보관됨' : '오프라인 — 저장되지 않음', tone: save.draftStored ? 'text-warning' : 'text-error' }
    case 'conflict': return { text: '다른 곳에서 수정되어 충돌이 있습니다', tone: 'text-warning' }
    case 'format': return { text: '형식 변경 확인이 필요해 저장을 보류했습니다', tone: 'text-warning' }
  }
})

watch(drawerOpen, (open) => {
  if (open) sync.updateDrafts()
})

async function refresh() {
  await sync.refresh(true)
  sync.updateDrafts()
}

function openMobileSheet() {
  sync.updateDrafts()
  drawerOpen.value = true
}

function retrySave() {
  header.retryActiveSave()
}
</script>

<template>
  <template v-if="loggedIn">
    <!-- 데스크톱: 기존 1클릭 동기화·새로고침 팝오버 유지 -->
    <UPopover v-model:open="popoverOpen" :content="{ align: 'end' }">
      <UTooltip text="연결·새로고침">
        <UButton
          :icon="sync.online.value ? 'i-material-symbols-sync' : 'i-material-symbols-cloud-off-outline'"
          :color="warning ? 'warning' : 'neutral'"
          variant="outline"
          class="hidden size-8 shrink-0 justify-center lg:inline-flex"
          :loading="running"
          aria-label="연결 상태와 새로고침"
          data-testid="memo-sync-open"
          @click="sync.updateDrafts()"
        />
      </UTooltip>
      <template #content>
        <div class="w-72 max-w-[calc(100vw-2rem)] space-y-3 p-3 text-sm" data-testid="memo-sync-panel">
          <p class="font-medium">{{ sync.online.value ? '온라인' : '오프라인' }}</p>
          <p class="text-xs text-muted">마지막 화면 갱신: {{ lastUpdated }}</p>
          <p v-if="sync.pendingDrafts.value" class="text-warning" data-testid="memo-sync-pending">이 기기에 보관 중인 수정 {{ sync.pendingDrafts.value }}개</p>
          <p v-if="sync.conflicts.value" class="text-warning">충돌 {{ sync.conflicts.value }}개는 해당 메모에서 확인해 주세요.</p>
          <p v-if="sync.state.value.status === 'error'" role="alert" class="text-error" data-testid="memo-sync-error">{{ sync.state.value.message }}</p>
          <div v-if="sync.pendingItems.value.length" class="max-h-48 space-y-2 overflow-y-auto" data-testid="memo-sync-drafts">
            <UButton v-for="(draft, index) in sync.pendingItems.value" :key="draft.id" :to="memoPath(draft.id)" color="neutral" variant="outline" class="w-full justify-start text-left" :data-testid="`memo-sync-draft-open-${index}`" @click="popoverOpen = false">
              <span class="min-w-0">
                <span class="block truncate">{{ draft.title || '제목 없음' }}</span>
                <span class="block text-xs text-muted">{{ draft.conflict ? '충돌 확인 필요' : draft.source ? '원문 편집에서 저장 필요' : draft.review ? '메모를 열어 형식 확인 필요' : '저장 재시도 대기' }}</span>
              </span>
            </UButton>
          </div>
          <p v-if="!sync.online.value" class="text-muted">현재 화면을 유지합니다. 연결이 돌아오면 저장을 재시도합니다. 원문·형식·충돌 확인이 필요한 수정은 메모를 열어 확인해 주세요.</p>
          <div class="flex justify-end">
            <UButton icon="i-material-symbols-refresh" :loading="running" :disabled="!sync.online.value" data-testid="memo-sync-refresh" @click="refresh">현재 화면 새로고침</UButton>
          </div>
        </div>
      </template>
    </UPopover>

    <!-- 모바일: 이상·진행 상태일 때만 소형 상태 칩 표시 (정상 상태에서는 완전 숨김) -->
    <UButton
      v-if="mobileChip"
      :color="mobileChip.color"
      variant="soft"
      size="xs"
      class="order-first relative h-7 shrink-0 gap-1 rounded-full px-2.5 text-xs before:content-[''] before:absolute before:-inset-y-2 before:-inset-x-1 lg:order-none lg:hidden"
      :aria-label="`동기화·저장 상태: ${mobileChip.label}`"
      data-testid="memo-sync-mobile-chip"
      @click="openMobileSheet"
    >
      <UIcon :name="mobileChip.icon" class="size-3.5 shrink-0" :class="mobileChip.spin && 'animate-spin'" />
      <span>{{ mobileChip.label }}</span>
    </UButton>

    <!-- 모바일 동기화·보관 초안 하단 시트 -->
    <UDrawer
      v-model:open="drawerOpen"
      title="동기화 및 저장 상태"
      description="연결 상태, 이 기기에 보관된 수정, 현재 화면 새로고침을 확인합니다."
      :ui="{ body: 'pb-[calc(1rem+env(safe-area-inset-bottom))]' }"
    >
      <template #body>
        <div class="space-y-4 text-sm" data-testid="memo-sync-drawer">
          <div class="space-y-1">
            <p class="font-medium">{{ sync.online.value ? '온라인' : '오프라인' }}</p>
            <p class="text-xs text-muted">마지막 화면 갱신: {{ lastUpdated }}</p>
            <p v-if="saveSummary" class="text-xs" :class="saveSummary.tone">{{ saveSummary.text }}</p>
          </div>

          <UButton
            v-if="header.activeSave.value?.status === 'error'"
            color="error"
            variant="soft"
            icon="i-material-symbols-refresh"
            class="h-10 w-full justify-center"
            data-testid="memo-sync-drawer-retry-save"
            @click="retrySave"
          >
            저장 다시 시도
          </UButton>

          <p v-if="sync.pendingDrafts.value" class="text-warning" data-testid="memo-sync-drawer-pending">이 기기에 보관 중인 수정 {{ sync.pendingDrafts.value }}개</p>
          <p v-if="sync.conflicts.value" class="text-warning">충돌 {{ sync.conflicts.value }}개는 해당 메모에서 확인해 주세요.</p>
          <p v-if="sync.state.value.status === 'error'" role="alert" class="text-error">{{ sync.state.value.message }}</p>

          <div v-if="sync.pendingItems.value.length" class="max-h-56 space-y-2 overflow-y-auto">
            <UButton
              v-for="(draft, index) in sync.pendingItems.value"
              :key="draft.id"
              :to="memoPath(draft.id)"
              color="neutral"
              variant="outline"
              class="min-h-10 w-full justify-start text-left"
              :data-testid="`memo-sync-drawer-draft-${index}`"
              @click="drawerOpen = false"
            >
              <span class="min-w-0">
                <span class="block truncate">{{ draft.title || '제목 없음' }}</span>
                <span class="block text-xs text-muted">{{ draft.conflict ? '충돌 확인 필요' : draft.source ? '원문 편집에서 저장 필요' : draft.review ? '메모를 열어 형식 확인 필요' : '저장 재시도 대기' }}</span>
              </span>
            </UButton>
          </div>

          <p v-if="!sync.online.value" class="text-xs text-muted">현재 화면을 유지합니다. 연결이 돌아오면 저장을 재시도합니다.</p>

          <UButton
            icon="i-material-symbols-refresh"
            class="h-10 w-full justify-center"
            :loading="running"
            :disabled="!sync.online.value"
            data-testid="memo-sync-drawer-refresh"
            @click="refresh"
          >
            현재 화면 새로고침
          </UButton>
        </div>
      </template>
    </UDrawer>
  </template>
</template>
