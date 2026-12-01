import { Component, createElement } from 'react'
import type { ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { CaptureUpdateAction, Excalidraw, loadFromBlob, MainMenu, serializeAsJSON } from '@excalidraw/excalidraw'
import type { ExcalidrawElement } from '@excalidraw/excalidraw/element/types'
import type { ExcalidrawImperativeAPI, ExcalidrawInitialDataState, ExcalidrawProps } from '@excalidraw/excalidraw/types'
import { z } from 'zod'
import '@excalidraw/excalidraw/index.css'
import { MCP_DIAGRAM_MARKER } from '../../shared/utils/memo-drawing'
import { createDrawingDiagram } from './memo-drawing-diagrams'
import type { MemoDrawingDiagram } from './memo-drawing-diagrams'

const sceneHeader = z.object({
  type: z.literal('excalidraw'),
  version: z.literal(2),
  elements: z.array(z.object({ type: z.string() })),
  files: z.strictObject({}),
})

function unsupported(type: string) {
  return type === 'image' || type === 'embeddable' || type === 'iframe'
}

async function restoreDrawing(scene: string) {
  const header = sceneHeader.parse(JSON.parse(scene))
  if (header.elements.some(element => unsupported(element.type))) throw new Error('Unsupported drawing element')
  const restored = await loadFromBlob(new Blob([scene], { type: 'application/json' }), null, null)
  if (restored.elements.length !== header.elements.length) throw new Error('Incomplete drawing scene')
  return {
    data: {
      elements: restored.elements,
      appState: { viewBackgroundColor: restored.appState.viewBackgroundColor },
      scrollToContent: true,
    } satisfies ExcalidrawInitialDataState,
    fitOnOpen: restored.elements.some(({ customData }) => customData && Object.hasOwn(customData, MCP_DIAGRAM_MARKER)),
  }
}

class DrawingErrorBoundary extends Component<{ children: ReactNode; onError: () => void }> {
  override state = { failed: false }
  static getDerivedStateFromError() { return { failed: true } }
  override componentDidCatch() { this.props.onError() }
  override render() { return this.state.failed ? null : this.props.children }
}

interface DrawingCanvasOptions {
  host: HTMLElement
  initialScene: string | null
  editable: boolean
  isCurrent: () => boolean
  onReady: (empty: boolean) => void
  onScene: (scene: string | null, mode?: 'validate') => boolean
  onError: () => void
  onUnsupported: () => void
  onToolbar: (host: HTMLDivElement | null) => void
}

export async function mountMemoDrawing(options: DrawingCanvasOptions) {
  const restored = options.initialScene === null ? null : await restoreDrawing(options.initialScene)
  if (!options.isCurrent()) return null
  const root = createRoot(options.host)
  let editable: boolean | undefined
  let lastRevision: string | null = null
  let api: ExcalidrawImperativeAPI | undefined

  const setApi = (instance: ExcalidrawImperativeAPI) => { api = instance }
  const renderToolbar = () => editable
    ? createElement('div', { className: 'memo-drawing-toolbar-slot', ref: options.onToolbar })
    : null

  const onChange: NonNullable<ExcalidrawProps['onChange']> = (elements, appState) => {
    if (!options.isCurrent() || appState.cursorButton === 'down') return
    const visible = elements.filter(element => !element.isDeleted)
    if (visible.some(element => unsupported(element.type))) {
      options.onUnsupported()
      return
    }
    // Viewport, zoom and selection callbacks keep the same element versions.
    const revision = JSON.stringify([appState.viewBackgroundColor, visible.map(element => [element.id, element.versionNonce])])
    if (revision === lastRevision) return
    const first = lastRevision === null
    lastRevision = revision
    if (first) {
      options.onReady(visible.length === 0)
      if (restored?.fitOnOpen && visible.length) fitDrawing(visible)
      return
    }
    if (!editable) return
    const scene = visible.length
      ? serializeAsJSON(visible, { viewBackgroundColor: appState.viewBackgroundColor }, {}, 'local')
      : null
    if (options.onScene(scene)) options.onReady(visible.length === 0)
  }

  const onPaste: NonNullable<ExcalidrawProps['onPaste']> = data => {
    if (!data.elements?.some(element => unsupported(element.type))) return true
    options.onUnsupported()
    return false
  }

  function insertDiagram(kind: MemoDrawingDiagram) {
    if (!api || !editable || lastRevision === null || !options.isCurrent()) return
    const existing = api.getSceneElements()
    const diagram = createDrawingDiagram(kind, existing)
    const { viewBackgroundColor } = api.getAppState()
    const scene = serializeAsJSON([...existing, ...diagram], { viewBackgroundColor }, {}, 'local')
    if (!options.onScene(scene, 'validate')) return

    api.updateScene({
      elements: [...api.getSceneElementsIncludingDeleted(), ...diagram],
      appState: { selectedElementIds: {} },
      captureUpdate: CaptureUpdateAction.IMMEDIATELY,
    })
    api.setActiveTool({ type: 'selection' })
    fitDrawing(diagram)
  }

  function fitDrawing(elements: readonly ExcalidrawElement[]) {
    if (!api) return
    const board = options.host.getBoundingClientRect()
    const toolbar = options.host.querySelector('.App-toolbar-container')?.getBoundingClientRect()
    const footer = options.host.querySelector('.App-bottom-bar footer, .layer-ui__wrapper__footer')?.getBoundingClientRect()
    api.scrollToContent(elements, {
      fitToViewport: true,
      maxZoom: 1,
      canvasOffsets: {
        top: (toolbar ? toolbar.bottom - board.top : 0) + 12,
        bottom: (footer ? board.bottom - footer.top : 0) + 12,
        left: 12,
        right: 12,
      },
    })
  }

  function setEditable(next: boolean) {
    if (editable === next) return
    editable = next
    root.render(createElement(DrawingErrorBoundary, { onError: options.onError, children: createElement(Excalidraw, {
      initialData: restored?.data ?? null,
      viewModeEnabled: !editable,
      theme: 'dark',
      autoFocus: false,
      handleKeyboardGlobally: false,
      validateEmbeddable: false,
      aiEnabled: false,
      langCode: 'ko-KR',
      onChange,
      onPaste,
      excalidrawAPI: setApi,
      renderTopRightUI: renderToolbar,
      children: createElement(MainMenu),
      UIOptions: {
        tools: { image: false },
        canvasActions: {
          loadScene: false,
          export: false,
          saveToActiveFile: false,
          saveAsImage: false,
          changeViewBackgroundColor: false,
          clearCanvas: false,
          toggleTheme: false,
        },
      },
    }) }))
  }

  setEditable(options.editable)
  return { setEditable, insertDiagram, unmount: () => root.unmount() }
}
