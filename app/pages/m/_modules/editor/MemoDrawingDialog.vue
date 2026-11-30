<script setup lang="ts">
import { DEFAULT_DRAWING_HEIGHT, drawingSize, MAX_DRAWING_SIZE, MIN_DRAWING_SIZE } from '~/utils/memo-drawing'
import type { DrawingSize } from '~/utils/memo-drawing'

const open = defineModel<boolean>('open', { required: true })
defineProps<{ error: string }>()
const emit = defineEmits<{ insert: [size: DrawingSize] }>()

const formId = useId()
const height = ref(String(DEFAULT_DRAWING_HEIGHT))
const validation = ref(false)
const size = computed(() => drawingSize.safeParse({ height: Number(height.value) }))
const invalid = computed(() => validation.value && !size.value.success)

watch(open, (value) => {
  if (!value) return
  height.value = String(DEFAULT_DRAWING_HEIGHT)
  validation.value = false
})

function submit() {
  validation.value = true
  if (size.value.success) emit('insert', size.value.data)
}
</script>

<template>
  <UModal v-model:open="open" title="그림 넣기" description="그림판은 메모의 본문 너비에 맞춰 표시됩니다." :close="false">
    <template #body>
      <form :id="formId" class="grid gap-2" novalidate @submit.prevent="submit">
        <label :for="`${formId}-height`" class="text-sm font-medium">높이 (px)</label>
        <UInput
          :id="`${formId}-height`"
          v-model="height"
          type="number"
          inputmode="numeric"
          :min="MIN_DRAWING_SIZE"
          :max="MAX_DRAWING_SIZE"
          step="1"
          required
          autofocus
          :aria-invalid="invalid || undefined"
          :aria-describedby="invalid ? `${formId}-validation` : undefined"
          class="min-w-0"
          data-testid="memo-drawing-height-input"
        />
        <p v-if="invalid" :id="`${formId}-validation`" class="text-sm text-error" role="alert">
          높이는 {{ MIN_DRAWING_SIZE }}~{{ MAX_DRAWING_SIZE }} 사이의 정수로 입력해 주세요.
        </p>
        <p v-else-if="error" class="text-sm text-error" role="alert">{{ error }}</p>
      </form>
    </template>
    <template #footer>
      <div class="flex w-full justify-end gap-2">
        <UButton color="neutral" variant="outline" data-testid="memo-drawing-cancel" @click="open = false">취소</UButton>
        <UButton type="submit" :form="formId" data-testid="memo-drawing-confirm">그림 넣기</UButton>
      </div>
    </template>
  </UModal>
</template>
