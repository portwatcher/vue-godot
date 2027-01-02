import {
  computed, type ComputedRef, defineComponent, getCurrentInstance, h, nextTick, onBeforeUnmount, onMounted, type PropType, provide, shallowReactive, shallowRef,
  type ShallowRef, type SlotsType, Suspense, type VNode, watch, withMemo,
} from 'vue'
import { followDrag } from './gesture.js'
import { useHeldUpdates } from './held-updates.js'
import { beginInteraction, untilAtRest } from './interactions.js'
import { animate, reducedMotion } from './motion.js'
import { PAGE_SCOPE, setPageScroller } from './scroller.js'

export interface StackEntry {
  /** One page has one key. The same key again keeps the page. */
  key: string
  /** A page of a tab bar. It stays for the whole run, and a change between two of them has no animation. */
  root?: boolean
}
export type StackAction = 'push' | 'pop' | 'replace'

interface Layer {
  readonly key: string
  readonly order: number
  readonly root: boolean
  readonly entry: ShallowRef<StackEntry>
  /** Whether the content is there. A page far below the one that shows loses it. */
  readonly ready: ShallowRef<boolean>
  readonly page: ShallowRef<HTMLElement | null>
  readonly scroller: ShallowRef<HTMLElement | null>
  /** What it rendered last. */
  readonly drawn: VNode[]
  /** How many elements it had when the user left it. */
  size?: number
}

const DURATION = 350
/** The curve of a page on iOS and, close to it, of one on Android: fast at first, with a long end. */
const EASING = 'cubic-bezier(0.3, 0.75, 0.25, 1)'
/** How far the page below moves to the side, as a part of its width. */
const PARALLAX = -0.28
/** A page whose async `setup` takes longer than this shows `fallback`. */
const PATIENCE = 150

const shifted = (part: number): string => `translateX(${(part * 100).toFixed(3)}%)`

/** Calls the `onActivated` or `onDeactivated` hooks that the components of a page left on it, as `<KeepAlive>` does. */
const PageContent = defineComponent({
  name: 'PageContent',
  props: { active: { type: Boolean, required: true } },
  setup(props, { slots, expose }) {
    const instance = getCurrentInstance()
    let told = false
    const tell = (): void => {
      if (!instance || told === props.active) return
      told = props.active
      const hooks: unknown = Reflect.get(instance, told ? 'a' : 'da')
      if (Array.isArray(hooks)) for (const hook of hooks) hook()
    }
    expose({ tell })
    watch(() => props.active, tell, { flush: 'post' })
    onMounted(tell)
    useHeldUpdates(() => props.active)
    return () => slots.default?.()
  },
})

/** What shows while the async `setup` of a page runs. Most pages are there before the first picture, and then it never renders. */
const Fallback = defineComponent({
  name: 'PageFallback',
  setup(_, { slots }) {
    const late = shallowRef(false)
    const timer = setTimeout(() => (late.value = true), PATIENCE)
    onBeforeUnmount(() => clearTimeout(timer))
    return () => h('div', { class: 'vg-stack-fallback' }, late.value ? slots.default?.() : undefined)
  },
})

/** One page. Vue takes it for a `<KeepAlive>`, so that the hooks of the components in it arrive at `PageContent`. */
const StackLayer = defineComponent({
  name: 'StackLayer',
  __isKeepAlive: true,
  props: {
    active: { type: Boolean, required: true },
    ready: { type: Boolean, required: true },
    scroller: { type: Object as PropType<ShallowRef<HTMLElement | null>>, required: true },
  },
  setup(props, { slots }) {
    const active = computed(() => props.active)
    provide(PAGE_SCOPE, { active, scroller: props.scroller })
    return () =>
      props.ready
        ? h(Suspense, { timeout: 0 }, {
            default: () => h(PageContent, { active: props.active }, { default: () => slots.default?.() }),
            fallback: () => h(Fallback, null, { default: () => slots.fallback?.() }),
          })
        : null
  },
})

/**
 * Pages on top of each other. The one that `entry` names shows, and the ones below it stay as they are, with their scroll
 * position. A new key slides in with its content, an older one slides back out. A page that the user left stays in memory for
 * a while, so the same key shows it again as it was.
 */
export const NavigationStack = defineComponent({
  name: 'NavigationStack',
  props: {
    entry: { type: Object as PropType<StackEntry>, required: true },
    /** What led to `entry`. Without it, a key that is in the stack pops, and any other one pushes. */
    action: { type: String as PropType<StackAction> },
    /** A drag from the left edge goes back. */
    edgeSwipe: { type: Boolean, default: false },
    /** Pages above the root that stay. Older ones are made again when the user comes back to them. */
    limit: { type: Number, default: 8 },
    /** Pages that the user went back from and that stay in memory. */
    keep: { type: Number, default: 4 },
    /** Elements that those pages have together at most. The last one stays, whatever its size. */
    keepSize: { type: Number, default: 1500 },
    animated: { type: Boolean, default: true },
  },
  emits: {
    /** The user swiped the page away. The app has to go back now. */
    back: () => true,
    /** The page shows and nothing moves. */
    settled: (_entry: StackEntry) => true,
  },
  slots: Object as SlotsType<{ default: { entry: StackEntry; active: boolean }; fallback: { entry: StackEntry } }>,
  setup(props, { slots, emit, expose }) {
    const roots = shallowReactive<Layer[]>([])
    const pushed = shallowReactive<Layer[]>([])
    /** Pages that the user went back from, the last one at the end. */
    const kept = shallowReactive<Layer[]>([])
    const root = shallowRef<Layer>()
    const leaving = shallowRef<Layer>()
    /** The page that shows at the side of a moving one. */
    const below = shallowRef<Layer>()
    const moving = shallowRef(false)
    const active: ComputedRef<Layer | undefined> = computed(() => pushed[pushed.length - 1] ?? root.value)
    let run = 0
    let made = 0
    /** The user has swiped the page out already. */
    let swiped = false
    let over = false

    let endMotion: (() => void) | undefined
    const setMoving = (on: boolean): void => {
      moving.value = on
      if (on) endMotion ??= beginInteraction()
      else {
        endMotion?.()
        endMotion = undefined
      }
    }

    const create = (entry: StackEntry): Layer => ({
      key: entry.key,
      order: made++,
      root: entry.root === true,
      entry: shallowRef(entry),
      ready: shallowRef(true),
      page: shallowRef(null),
      scroller: shallowRef(null),
      drawn: [],
    })
    /** The page of a new entry: the one that the user left before, from its top, or a new one. */
    const open = (entry: StackEntry): Layer => {
      const index = kept.findIndex((layer) => layer.key === entry.key)
      if (index < 0) return create(entry)
      const [layer] = kept.splice(index, 1)
      layer.entry.value = entry
      layer.size = undefined
      if (layer.scroller.value) layer.scroller.value.scrollTop = 0
      return layer
    }
    /** Takes the pages above `length` out of the stack. */
    const leave = (length: number): void => {
      const gone = pushed.splice(length).filter((layer) => layer.ready.value)
      if (props.keep) kept.push(...gone)
    }
    const tooMany = (): boolean => {
      if (kept.length > props.keep) return true
      if (kept.length < 2) return false
      for (const layer of kept) layer.size ??= layer.page.value?.getElementsByTagName('*').length
      return kept.reduce((sum, { size = 0 }) => sum + size, 0) > props.keepSize
    }
    let trims = false
    /** Lets old pages go. Each one is a long piece of work, so it waits until the app rests. */
    const trim = async (): Promise<void> => {
      if (trims) return
      trims = true
      await untilAtRest()
      while (!over && tooMany()) {
        kept.shift()
        await nextTick()
        await untilAtRest()
      }
      trims = false
    }
    const settle = (): void => {
      leaving.value = undefined
      below.value = undefined
      setMoving(false)
      for (const layer of [...roots, ...pushed, ...kept]) {
        const style = layer.page.value?.style
        if (!style) continue
        style.transition = ''
        style.transform = ''
      }
      const old = pushed.length - props.limit
      if (old > 0) for (const layer of pushed.slice(0, old)) if (layer.ready.value) layer.ready.value = false
      setPageScroller(active.value?.scroller.value ?? null)
      if (active.value) emit('settled', active.value.entry.value)
      if (kept.length) void trim()
    }
    const slide = async (top: Layer, other: Layer | undefined, from: number, to: number): Promise<void> => {
      const mine = ++run
      setMoving(true)
      below.value = other
      await nextTick()
      if (mine !== run) return
      setPageScroller(active.value?.scroller.value ?? null)
      const pages = [
        { layer: top, at: (part: number) => shifted(part) },
        { layer: other, at: (part: number) => shifted((1 - part) * PARALLAX) },
      ]
      for (const { layer, at } of pages) if (layer?.page.value) layer.page.value.style.transform = at(from)
      await animate(pages.map(({ layer, at }) => ({ element: layer?.page.value, transform: at(to) })), DURATION * Math.max(Math.abs(to - from), 0.4), EASING)
      if (mine === run) settle()
    }
    /** Shows the page without a motion. */
    const jump = (): void => {
      run++
      void nextTick(settle)
    }

    const go = (entry: StackEntry, first: boolean): void => {
      const old = active.value
      if (old?.key === entry.key) {
        old.entry.value = entry
        return
      }
      const still = first || !props.animated || reducedMotion()
      if (moving.value) {
        run++
        settle()
      }
      const done = swiped
      swiped = false
      if (entry.root) {
        let next = roots.find((layer) => layer.key === entry.key)
        if (!next) roots.push((next = create(entry)))
        next.entry.value = entry
        const back = pushed.length > 0 && props.action !== 'replace' && (props.action === 'pop' || root.value === next || !root.value)
        leave(0)
        root.value = next
        if (back && !still && !done && old) {
          leaving.value = old
          void slide(old, next, 0, 1)
        } else jump()
        return
      }
      const index = pushed.findIndex((layer) => layer.key === entry.key)
      if (index >= 0) {
        const layer = pushed[index]
        layer.entry.value = entry
        layer.ready.value = true
        leave(index + 1)
        if (still || done || !old) jump()
        else {
          leaving.value = old
          void slide(old, layer, 0, 1)
        }
        return
      }
      if (props.action === 'replace') {
        pushed.pop()
        pushed.push(open(entry))
        jump()
      } else if (props.action === 'pop' && old && !still) {
        // A page that was open before the app started: it comes from below.
        leave(0)
        const layer = open(entry)
        pushed.push(layer)
        if (done) return jump()
        leaving.value = old
        void slide(old, layer, 0, 1)
      } else {
        const layer = open(entry)
        pushed.push(layer)
        if (still || !old) jump()
        else void slide(layer, old, 1, 0)
      }
    }
    go(props.entry, true)
    // Before the render and not at once: `action` arrives after `entry`.
    watch(() => props.entry, (entry) => go(entry, false))

    const edge = shallowRef<HTMLElement>()
    let stop: (() => void) | undefined
    onMounted(() => {
      watch(edge, (element) => {
        stop?.()
        stop = element && followDrag(element, {
          start: (drag) => {
            if (moving.value || !pushed.length || drag.x <= Math.abs(drag.y)) return false
            run++
            setMoving(true)
            below.value = pushed[pushed.length - 2] ?? root.value
            return true
          },
          move: ({ x }) => {
            const top = active.value?.page.value
            const part = Math.min(Math.max(x / window.innerWidth, 0), 1)
            if (top) top.style.transform = shifted(part)
            if (below.value?.page.value) below.value.page.value.style.transform = shifted((1 - part) * PARALLAX)
          },
          end: ({ x, speedX }, cancelled) => {
            const top = active.value
            if (!top) return
            const part = Math.min(Math.max(x / window.innerWidth, 0), 1)
            const leaves = !cancelled && (speedX > 0.3 || (part > 0.4 && speedX > -0.3))
            if (!leaves) return void slide(top, below.value, part, 0)
            const mine = ++run
            const pages = [{ element: top.page.value, transform: shifted(1) }, { element: below.value?.page.value, transform: shifted(0) }]
            void animate(pages, DURATION * Math.max(1 - part, 0.4), EASING).then(() => {
              if (mine !== run) return
              swiped = true
              emit('back')
              // An app that does not go back gets its page again.
              setTimeout(() => {
                if (mine !== run) return
                swiped = false
                settle()
              }, 600)
            })
          },
        })
      }, { immediate: true })
    })
    onBeforeUnmount(() => {
      over = true
      run++
      stop?.()
      endMotion?.()
      setPageScroller(null)
    })
    expose({ depth: computed(() => pushed.length), moving })

    const renderLayer = (layer: Layer, index: number): VNode => {
      const shows = layer === active.value
      const visible = shows || layer === leaving.value || layer === below.value
      const entry = layer.entry.value
      // One that nobody sees stays as it is: many pages wait here, and each step would render all of them again.
      return withMemo([visible ? Symbol() : entry, layer.ready.value], () => h(
        'div',
        {
          key: layer.key,
          ref: (element) => (layer.page.value = element as HTMLElement | null),
          class: ['vg-stack-page', layer.root ? 'vg-stack-root' : 'vg-stack-pushed', !visible && 'vg-stack-hidden', visible && moving.value && 'vg-stack-moving'],
          // Not a variable of its own: everything in the page would inherit it and get its style again with each push.
          style: { zIndex: `calc(var(${layer.root ? '--vg-stack-layer' : '--vg-stack-pushed-layer'}) + ${index})` },
          'aria-hidden': shows ? undefined : 'true',
        },
        [
          h('div', { ref: (element) => (layer.scroller.value = element as HTMLElement | null), class: 'vg-stack-scroller' }, [
            h(StackLayer, { active: shows, ready: layer.ready.value, scroller: layer.scroller }, {
              default: () => slots.default?.({ entry, active: shows }),
              fallback: () => slots.fallback?.({ entry }),
            }),
          ]),
          props.edgeSwipe && shows && !layer.root ? h('div', { ref: edge, class: 'vg-stack-edge' }) : null,
        ],
      ), layer.drawn, 0)
    }
    return () => {
      const top = leaving.value
      const upper = top && !top.root ? [...pushed, top] : pushed
      const all = [...roots.entries(), ...upper.entries(), ...kept.filter((layer) => layer !== top).entries()]
      // Always in the order in which they were made: a page that changes its place in the document loses its scroll position.
      return all.sort(([, one], [, other]) => one.order - other.order).map(([index, layer]) => renderLayer(layer, index))
    }
  },
})
