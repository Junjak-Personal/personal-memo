<script setup lang="ts">
const route = useRoute()
const documentPending = useState('memo-document-pending', () => false)
const header = useAppHeader()
const shortcuts = useAppShortcuts()
const contextActive = computed(() => header.mode.value !== 'normal')
const flushBottom = computed(() => route.meta.flushBottom === true)

shortcuts.mountGlobalListener()
</script>

<template>
  <UDashboardGroup unit="rem" storage="local">
    <AppSidebar />
    <ShortcutsHelpModal />
    <!-- 페이지 페이드는 본문에만 적용한다 — 헤더와 목록 버튼은 화면이 바뀌어도 그대로 둔다. -->
    <UDashboardPanel
      id="main"
      :ui="{
        root: 'isolate min-h-0',
        body: flushBottom
          ? 'p-0 sm:p-0 gap-0 sm:gap-0 overflow-y-hidden'
          : 'p-0 sm:p-0 gap-0 sm:gap-0 pb-[env(safe-area-inset-bottom)] sm:pb-[env(safe-area-inset-bottom)]',
      }"
    >
      <template #header>
        <div class="relative shrink-0 bg-default pt-[env(safe-area-inset-top)]" data-testid="app-header">
          <progress v-if="documentPending" aria-label="메모를 불러오는 중" class="absolute inset-x-0 top-0 z-10 h-0.5 w-full accent-primary" data-testid="memo-navigation-progress" />
          <div :inert="documentPending">
            <UDashboardNavbar
              :class="contextActive && 'hidden lg:flex'"
              :ui="{
                root: 'ps-[max(1rem,env(safe-area-inset-left))] pe-[max(1rem,env(safe-area-inset-right))] sm:ps-[max(1.5rem,env(safe-area-inset-left))] sm:pe-[max(1.5rem,env(safe-area-inset-right))]',
                left: 'min-w-0 flex-1 lg:flex-initial',
                title: 'min-w-0 flex-1',
                center: 'min-w-0 overflow-x-auto',
                right: 'shrink-0',
              }"
            >
              <!-- 폰에서 목록을 여는 버튼 — PC 의 펼치기와 같은 » (≡ 대신, 2026-10-15 사용자 요청) -->
              <template #toggle>
                <UDashboardSidebarToggle icon="i-lucide-chevrons-right" class="relative size-9 shrink-0 justify-center before:content-[''] before:absolute before:-inset-1" data-testid="app-sidebar-toggle" />
              </template>
              <template #leading>
                <UTooltip :text="`사이드바 토글 (${shortcuts.formatHint('toggle-sidebar')})`">
                  <UDashboardSidebarCollapse data-testid="app-sidebar-collapse" />
                </UTooltip>
              </template>
              <template #title>
                <span id="app-header-title" class="block min-w-0 truncate" />
              </template>
              <div id="app-header-toolbar" class="min-w-0" />
              <template #right>
                <div class="flex shrink-0 items-center gap-1.5">
                  <div id="app-header-actions" class="flex shrink-0 items-center gap-1.5" />
                  <MemoSyncStatus />
                </div>
              </template>
            </UDashboardNavbar>
            <div
              id="app-header-context"
              class="flex min-h-(--ui-header-height) flex-col justify-center border-b border-default ps-[max(1rem,env(safe-area-inset-left))] pe-[max(1rem,env(safe-area-inset-right))] empty:hidden lg:hidden"
              data-testid="app-header-context"
            />
            <div id="app-header-secondary" class="empty:hidden" />
          </div>
        </div>
      </template>
      <template #body>
        <slot />
      </template>
    </UDashboardPanel>
  </UDashboardGroup>
</template>
