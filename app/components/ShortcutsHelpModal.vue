<script setup lang="ts">
import { formatComboTokens, groupedShortcuts } from '~/utils/shortcuts'
import { buildLauncherUrl, LAUNCHER_URLS } from '~/utils/url-actions'

const shortcuts = useAppShortcuts()
const toast = useToast()

const groups = groupedShortcuts()
const copiedId = ref<string | null>(null)
let copiedTimer: ReturnType<typeof setTimeout> | null = null

const origin = computed(() => (typeof window !== 'undefined' ? window.location.origin : ''))

onBeforeUnmount(() => {
  if (copiedTimer) clearTimeout(copiedTimer)
})

async function copyLauncherUrl(id: string, path: string) {
  const url = buildLauncherUrl(origin.value, path)
  try {
    await navigator.clipboard.writeText(url)
    copiedId.value = id
    if (copiedTimer) clearTimeout(copiedTimer)
    copiedTimer = setTimeout(() => {
      copiedId.value = null
      copiedTimer = null
    }, 1500)
  } catch {
    toast.add({ color: 'error', title: '복사하지 못했습니다', description: url })
  }
}
</script>

<template>
  <UModal
    v-model:open="shortcuts.helpOpen.value"
    title="단축키"
    :ui="{
      content: 'sm:max-w-md',
      header: 'min-h-0 px-4 py-3',
      body: 'px-4 py-3 sm:px-4 sm:py-3',
    }"
  >
    <template #body>
      <div class="space-y-3" data-shortcut-modal="shortcuts-help" data-testid="shortcuts-help-modal">
        <section
          v-for="group in groups"
          :key="group.id"
          class="space-y-1"
          :data-testid="`shortcuts-group-${group.id}`"
        >
          <h3 class="text-[11px] font-medium text-muted">{{ group.label }}</h3>
          <ul class="divide-y divide-default/60">
            <li
              v-for="item in group.items"
              :key="item.id"
              class="flex items-center justify-between gap-3 py-1.5 text-sm"
              :data-testid="`shortcut-row-${item.id}`"
            >
              <span class="truncate text-default">{{ item.label }}</span>
              <span class="flex shrink-0 items-center gap-1.5">
                <template v-for="(combo, index) in item.combos" :key="index">
                  <span v-if="index > 0" class="text-[11px] text-dimmed">/</span>
                  <span class="inline-flex items-center gap-0.5">
                    <kbd
                      v-for="(token, tokenIndex) in formatComboTokens(combo, shortcuts.platform.value)"
                      :key="tokenIndex"
                      class="inline-flex h-5 min-w-5 items-center justify-center rounded border border-default bg-elevated px-1.5 font-sans text-[11px] font-medium leading-none text-muted"
                    >
                      {{ token }}
                    </kbd>
                  </span>
                </template>
              </span>
            </li>
          </ul>
        </section>

        <details class="group border-t border-default pt-2.5" data-testid="shortcuts-launcher-urls">
          <summary class="flex cursor-pointer list-none items-center justify-between text-xs text-muted select-none hover:text-default">
            <span>외부 런처 URL (Floe · BTT · Raycast)</span>
            <UIcon name="i-material-symbols-chevron-right" class="size-4 transition-transform group-open:rotate-90" />
          </summary>
          <div class="mt-2 space-y-1">
            <div
              v-for="item in LAUNCHER_URLS"
              :key="item.id"
              class="flex items-center justify-between gap-2 py-0.5 text-xs"
            >
              <span class="shrink-0 text-muted">{{ item.label }}</span>
              <code class="min-w-0 flex-1 truncate text-end font-mono text-[11px] text-dimmed">{{ item.path }}</code>
              <UButton
                :icon="copiedId === item.id ? 'i-material-symbols-check' : 'i-material-symbols-content-copy'"
                color="neutral"
                variant="ghost"
                size="xs"
                class="size-6 shrink-0 justify-center"
                :aria-label="`${item.label} URL 복사`"
                :data-testid="`launcher-url-copy-${item.id}`"
                @click="copyLauncherUrl(item.id, item.path)"
              />
            </div>
            <p class="pt-1 text-[11px] text-dimmed">/new?folder=폴더&amp;title=제목&amp;text=내용 지원</p>
          </div>
        </details>
      </div>
    </template>
  </UModal>
</template>
