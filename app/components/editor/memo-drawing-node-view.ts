import { VueNodeViewRenderer } from '@tiptap/vue-3'
import { MemoDrawing } from '~/utils/memo-drawing'
import MemoDrawingNode from './MemoDrawingNode.vue'

export const MemoDrawingWithView = MemoDrawing.extend({
  addNodeView() {
    return VueNodeViewRenderer(MemoDrawingNode, {
      stopEvent: ({ event }) => event.target instanceof Element && !!event.target.closest('[data-memo-drawing-controls]'),
    })
  },
})
