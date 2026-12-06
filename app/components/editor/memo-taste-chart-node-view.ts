import { VueNodeViewRenderer } from '@tiptap/vue-3'
import { MemoTasteChart } from '~/utils/memo-taste-chart'
import MemoTasteChartNode from './MemoTasteChartNode.vue'

export const MemoTasteChartWithView = MemoTasteChart.extend({
  addNodeView() {
    return VueNodeViewRenderer(MemoTasteChartNode, {
      stopEvent: ({ event }) => event.target instanceof Element && !!event.target.closest('[data-memo-taste-chart-controls]'),
    })
  },
})
