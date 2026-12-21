<script setup lang="ts">
import type { TastingBeverage } from '@junjak-personal/design-system-vue/charts'
import { NodeViewWrapper, nodeViewProps } from '@tiptap/vue-3'
import { defineAsyncComponent, h } from 'vue'
import {
  editTasteProfile, emptyTasteProfile, parseTasteChart, parseTasteChartKind, previousTasteSummary, tasteChartLabels,
  tasteChartMarker, type TasteProfile, type TasteProfileChange,
} from '~/utils/memo-taste-chart'

const TastingProfileChart = defineAsyncComponent({
  loader: async () => {
    const [charts] = await Promise.all([
      import('@junjak-personal/design-system-vue/charts'),
      import('~/assets/css/memo-taste-chart.css'),
    ])
    return charts.TastingProfileChart
  },
  loadingComponent: () => h('div', { class: 'px-3 py-4 text-sm text-muted', role: 'status' }, '시음 차트를 불러오는 중입니다.'),
  errorComponent: () => h('div', { class: 'px-3 py-4 text-sm text-error', role: 'alert' }, '시음 차트를 불러오지 못했습니다.'),
})

const props = defineProps(nodeViewProps)
const editable = ref(props.editor.isEditable)
const profile = computed(() => parseTasteChart(typeof props.node.attrs.chart === 'string' ? props.node.attrs.chart : ''))
const originalPoint = computed(() => profile.value ? previousTasteSummary(profile.value) : '')
const pendingKind = ref<TastingBeverage | null>(null)
const profileHasData = computed(() => {
  const value = profile.value
  if (!value) return false
  return !!value.previousPoint || Object.keys(value.scores).length > 0 || Object.keys(value.notes).length > 0 || value.attributes.length > 0
    || (value.kind === 'sake' && value.sakePoint !== null)
    || (value.kind === 'whisky' && Object.keys(value.whiskyStageNotes).length > 0)
})

function syncEditable() {
  editable.value = props.editor.isEditable
  if (!editable.value) pendingKind.value = null
}

onMounted(() => props.editor.on('update', syncEditable))
onBeforeUnmount(() => props.editor.off('update', syncEditable))

function save(next: TasteProfile) {
  if (props.editor.isEditable) props.updateAttributes({ chart: tasteChartMarker(next) })
}

function changeKind(event: Event) {
  if (!(event.target instanceof HTMLSelectElement) || !profile.value) return
  const kind = parseTasteChartKind(event.target.value)
  if (!kind || kind === profile.value.kind) return
  if (profileHasData.value) {
    event.target.value = profile.value.kind
    pendingKind.value = kind
  } else {
    save(emptyTasteProfile(kind))
  }
}

function confirmKind() {
  if (pendingKind.value) save(emptyTasteProfile(pendingKind.value))
  pendingKind.value = null
}

function saveProfile(changes: TasteProfileChange) {
  if (!profile.value) return
  const next = editTasteProfile(profile.value, changes)
  if (next) save(next)
}
</script>

<template>
  <NodeViewWrapper data-testid="memo-taste-chart-block">
    <form
      v-if="profile"
      class="w-full min-w-0 rounded-xl border border-default bg-muted/40 px-3 py-3 sm:px-4"
      contenteditable="false"
      data-jds-theme
      data-memo-taste-chart-controls
      @submit.prevent
    >
      <header v-if="editable" class="mb-3 flex items-center justify-end gap-2">
        <label class="text-sm text-muted">
          술 종류
          <select
            :value="profile.kind"
            class="ms-1 min-h-8 max-w-full rounded-md border border-default bg-default px-2 text-sm text-highlighted focus-visible:outline-2 focus-visible:outline-primary"
            data-testid="memo-taste-chart-kind-select"
            @change="changeKind"
          >
            <option v-for="(label, kind) in tasteChartLabels" :key="kind" :value="kind">{{ label }}</option>
          </select>
        </label>
      </header>
      <div v-if="pendingKind" class="mb-3 grid gap-2 rounded-md border border-default bg-default p-3 text-sm">
        <span role="status">술 종류를 바꾸면 이 차트에 입력한 시음 기록이 지워집니다.</span>
        <div class="flex flex-wrap justify-end gap-2">
          <UButton type="button" color="neutral" variant="outline" size="sm" data-testid="memo-taste-kind-cancel" @click="pendingKind = null">
            취소
          </UButton>
          <UButton type="button" color="error" variant="solid" size="sm" data-testid="memo-taste-kind-confirm" @click="confirmKind">
            술 종류 변경
          </UButton>
        </div>
      </div>
      <p v-if="originalPoint" class="mb-3 break-keep text-sm text-muted" data-testid="memo-taste-chart-original-point">
        이전 5×5 기록 · {{ originalPoint }}
      </p>
      <TastingProfileChart
        :key="profile.kind"
        :label="`${tasteChartLabels[profile.kind]} 향·맛 차트`"
        :beverage="profile.kind"
        :editable="editable"
        :scores="profile.scores"
        :notes="profile.notes"
        :attributes="profile.attributes"
        :sake-point="profile.kind === 'sake' ? profile.sakePoint : undefined"
        :whisky-stage-notes="profile.kind === 'whisky' ? profile.whiskyStageNotes : undefined"
        data-testid="memo-taste-chart-profile"
        @update:scores="scores => saveProfile({ scores })"
        @update:notes="notes => saveProfile({ notes })"
        @update:attributes="attributes => saveProfile({ attributes })"
        @update:sake-point="sakePoint => saveProfile({ sakePoint })"
        @update:whisky-stage-notes="whiskyStageNotes => saveProfile({ whiskyStageNotes })"
      />
    </form>
    <div v-else class="rounded-xl border border-default bg-muted/40 px-4 py-3 text-sm text-muted" role="status">
      향·맛 차트를 읽을 수 없습니다.
    </div>
  </NodeViewWrapper>
</template>
