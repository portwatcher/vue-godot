import {
  Screen3D as ScreenOnMesh,
  type Screen3DSettings,
  type ScreenKeyboard,
} from '@vue-godot/browser/screen-3d'
import {
  computed,
  defineComponent,
  h,
  onBeforeUnmount,
  onMounted,
  provide,
  shallowRef,
  toRaw,
  watch,
} from '@vue/runtime-core'
import type { CollisionObject3D, Mesh, MeshInstance3D, SubViewport, Vector3 } from 'godot'
import { provideNoInsets } from '../utils/nativeInsets.js'
import {
  createHtmlStyleContextForViewport,
  htmlStyleContextKey,
  refreshHtmlStyleContextViewport,
  useHtmlStyleContext,
} from '../utils/styleResolver.js'

const MOUSE_FILTER_IGNORE = 2
const DEFAULT_RESOLUTION = [1280, 720] as const

/**
 * <Screen3D> — an interface on a mesh in the 3D world, such as the picture of a television.
 *
 * It is a `MeshInstance3D`: its attributes (`position`, `rotation`, `layers`, …) go to that
 * node, and its parent has to be a node of a 3D scene. The slot is drawn into a `SubViewport`
 * of the size `resolution`, and the mouse, touches and keys work on it.
 *
 * Usage:
 *   <Screen3D :resolution="[1280, 720]" :width="1.6" :position="place" @keyboard="typing = $event">
 *     <Button @click="start">Start</Button>
 *   </Screen3D>
 */
export const Screen3D = defineComponent({
  name: 'Screen3D',
  inheritAttrs: false,
  props: {
    resolution: {
      type: Array as unknown as () => readonly [width: number, height: number],
      default: undefined,
    },
    width: { type: Number, default: undefined },
    pixelRatio: { type: Number, default: undefined },
    mesh: { type: Object as () => Mesh, default: undefined },
    target: { type: Object as () => MeshInstance3D | null, default: undefined },
    surface: { type: Number, default: 0 },
    transparent: { type: Boolean, default: false },
    lit: { type: Boolean, default: false },
    doubleSided: { type: Boolean, default: false },
    update: { type: String as () => 'auto' | 'always', default: undefined },
    keyboard: { type: String as () => ScreenKeyboard, default: undefined },
    interactive: { type: Boolean, default: true },
    occlusionMask: { type: Number, default: undefined },
    occlusionMargin: { type: Number, default: undefined },
    occlusionIgnore: {
      type: Array as unknown as () => readonly CollisionObject3D[],
      default: undefined,
    },
    maxDistance: { type: Number, default: undefined },
  },
  emits: {
    keyboard: (active: boolean) => typeof active === 'boolean',
    pointerenter: () => true,
    pointerleave: () => true,
  },
  setup(props, { attrs, slots, emit, expose }) {
    const node = shallowRef<MeshInstance3D | null>(null)
    const viewport = shallowRef<SubViewport | null>(null)
    const screen = shallowRef<ScreenOnMesh | null>(null)

    // Media queries ask for the size of this screen, and no notch or keyboard covers a part of it.
    const size = computed(() => {
      const [width, height] = props.resolution ?? DEFAULT_RESOLUTION
      return { width, height }
    })
    const styleContext = createHtmlStyleContextForViewport(useHtmlStyleContext(), size.value)
    provide(htmlStyleContextKey, styleContext)
    watch(size, (next) => refreshHtmlStyleContextViewport(styleContext, next), { flush: 'sync' })
    provideNoInsets()

    const settings = (): Screen3DSettings => ({
      resolution: props.resolution ?? DEFAULT_RESOLUTION,
      width: props.width,
      pixelRatio: props.pixelRatio,
      mesh: toRaw(props.mesh),
      transparent: props.transparent,
      lit: props.lit,
      doubleSided: props.doubleSided,
      update: props.update,
      keyboard: props.keyboard,
      interactive: props.interactive,
      occlusionMask: props.occlusionMask,
      occlusionMargin: props.occlusionMargin,
      occlusionIgnore: props.occlusionIgnore?.map((body) => toRaw(body)),
      maxDistance: props.maxDistance,
    })

    function open(): void {
      screen.value?.dispose()
      screen.value = null
      // `null` is the template ref of a model that is not there yet.
      if (!node.value || !viewport.value || props.target === null) return
      screen.value = new ScreenOnMesh({
        ...settings(),
        target: toRaw(props.target) ?? node.value,
        surface: props.surface,
        viewport: viewport.value,
        onKeyboard: (active) => emit('keyboard', active),
        onPointerEnter: () => emit('pointerenter'),
        onPointerLeave: () => emit('pointerleave'),
      })
    }

    onMounted(open)
    watch([() => props.target, () => props.surface], open, { flush: 'post' })
    watch(settings, (next) => screen.value?.configure(next), { flush: 'post' })
    onBeforeUnmount(() => {
      screen.value?.dispose()
      screen.value = null
    })

    expose({
      /** The `MeshInstance3D`. */
      node,
      /** The `SubViewport` with the content. */
      viewport,
      /** The keys go back to the game, and open lists close. */
      releaseKeyboard: () => screen.value?.releaseKeyboard(),
      /** After a change that Godot does not tell, such as an animated shader. */
      redraw: () => screen.value?.redraw(),
      /** The place in the world of a point of the content. */
      toWorld: (x: number, y: number): Vector3 | null => screen.value?.toWorld(x, y) ?? null,
    })

    return () =>
      h('MeshInstance3D', { ...attrs, ref: node }, [
        h('SubViewport', { ref: viewport }, [
          h(
            'MarginContainer',
            { anchor_right: 1, anchor_bottom: 1, mouse_filter: MOUSE_FILTER_IGNORE },
            slots.default?.(),
          ),
        ]),
      ])
  },
})
