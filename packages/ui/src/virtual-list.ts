import { type Component, defineComponent, h, inject, type InjectionKey, nextTick, onBeforeUnmount, onMounted, type PropType, provide, type Ref, shallowRef, type SlotsType, type VNode, watch } from 'vue'
import { afterInteractions, untilAtRest } from './interactions.js'
import { findScroller, portHeight, portTop, scrollTarget, usePageScope } from './scroller.js'

export type RowKey = string | number

/** How many parts of a row are there. A row that is heavy to make adds one part in each frame. */
const ROW_STAGE: InjectionKey<Readonly<Ref<number>>> = Symbol('vue-godot-row-stage')
const COMPLETE: Readonly<Ref<number>> = shallowRef(Infinity)
/** The time in one frame for new rows, in milliseconds. */
const SLICE = 6

/**
 * The parts that a row of a `VirtualList` with `stages` shows now: 0 in its first frame, 1 in the next one and so on.
 * Components outside of a list have all parts at once.
 */
export function useRowStage(): Readonly<Ref<number>> {
  return inject(ROW_STAGE, COMPLETE)
}

/** A row renders again only when its item changes, not when the list moves on. */
const ListRow = defineComponent({
  name: 'ListRow',
  props: { item: { type: null as unknown as PropType<unknown>, required: true }, index: { type: Number, required: true }, gap: { type: Number, default: 0 }, stage: { type: Object as PropType<Readonly<Ref<number>>>, required: true } },
  setup(props, { slots }) {
    provide(ROW_STAGE, props.stage)
    return () => h('div', { class: 'vg-list-row', style: props.gap ? { paddingBottom: `${props.gap}px` } : undefined }, slots.default?.({ item: props.item, index: props.index }))
  },
})

/**
 * A list that has only the rows in and near the window. Rows can have any height. New ones come a few in each frame,
 * so a fast throw never waits for a whole page of them.
 */
export const VirtualList = defineComponent({
  name: 'VirtualList',
  props: {
    items: { type: Array as PropType<readonly unknown[]>, required: true },
    itemKey: { type: Function as PropType<(item: never, index: number) => RowKey>, required: true },
    /** The height of a row that was not measured yet. After that, the mean of the measured ones. */
    estimate: { type: Number, default: 240 },
    /** The rows above and below the window, as a part of its height. */
    overscan: { type: Number, default: 1 },
    /** New rows in one frame. */
    perFrame: { type: Number, default: 1 },
    /** The frames in which a new row comes, see `useRowStage`. */
    stages: { type: Number, default: 1 },
    gap: { type: Number, default: 0 },
    as: { type: [String, Object] as PropType<string | Component>, default: 'div' },
  },
  emits: {
    /** The window is near the end of the rows. */
    end: () => true,
  },
  slots: Object as SlotsType<{ default: { item: never; index: number } }>,
  setup(props, { slots, emit, expose }) {
    const root = shallowRef<HTMLElement>()
    /** The rows that exist: the first one, and the one after the last. */
    const range = shallowRef<readonly [number, number]>([0, 0])
    const page = usePageScope()
    const heights = new Map<RowKey, number>()
    const rows = new Map<Element, RowKey>()
    const stages = new Map<RowKey, Ref<number>>()
    let gone = false
    /** Whether the list of a page that does not show waits for the app to rest. */
    let waits = false
    let measured = 0
    let scroller: HTMLElement | undefined
    let frame = 0
    let told = -1
    let keys: RowKey[] = []
    /** The place of each row, and of the end. */
    let places: number[] = [0]

    const shows = (): boolean => page?.active.value !== false
    const mean = (): number => (heights.size ? measured / heights.size : props.estimate + props.gap)
    const place = (): void => {
      const usual = mean()
      let at = 0
      places = [0]
      for (const key of keys) places.push((at += heights.get(key) ?? usual))
    }
    /** The row at a place in the list. */
    const rowAt = (at: number): number => {
      let [low, high] = [0, keys.length]
      while (low < high) {
        const middle = (low + high) >> 1
        if (places[middle + 1] <= at) low = middle + 1
        else high = middle
      }
      return low
    }
    const between = (value: number, low: number, high: number): number => Math.min(Math.max(value, low), high)

    /** Adds one part of the rows that the window needs, and says whether more are to come. The ones that show come first. */
    const grow = (): 'seen' | 'near' | undefined => {
      const element = root.value
      const count = keys.length
      const height = element && scroller && count ? portHeight(scroller) : 0
      if (!element || !scroller || !height) return
      let [start, end] = range.value
      // A page that does not show has the place of the one that does: it gets the rows for its first picture.
      const hidden = !shows()
      const top = hidden ? places[start] : portTop(scroller) - element.getBoundingClientRect().top
      const more = hidden ? 0 : height * props.overscan
      const first = between(rowAt(top), 0, count - 1)
      const last = between(rowAt(top + height) + 1, first + 1, count)
      const from = between(rowAt(top - more), 0, first)
      const to = between(rowAt(top + height + more) + 1, last, count)
      if (end <= first || start >= last || start >= end) [start, end] = [first, first]
      let left = Math.max(props.perFrame, 1)
      let parts = false
      for (const stage of stages.values()) {
        if (left <= 0 || stage.value >= props.stages - 1) continue
        stage.value++
        left--
        parts = true
      }
      while (left > 0 && (end < to || start > from)) {
        // What shows comes first, then what is below it, because most people scroll down.
        if (end < last || (end < to && start <= first)) end++
        else if (start > from) start--
        else break
        left--
      }
      // Rows go away later than they come, so a finger that goes up and down makes nothing.
      const far = height * 0.75
      if (!hidden) {
        while (end > to && end > start + 1 && places[end - 1] > top + height + more + far) end--
        while (start < from && start < end - 1 && places[start + 1] < top - more - far) start++
      }
      if (start !== range.value[0] || end !== range.value[1]) {
        range.value = [start, end]
        parts ||= props.stages > 1
      }
      if (to === count && told !== count && !hidden) {
        told = count
        emit('end')
      }
      if (parts || end < last || start > first) return 'seen'
      return end < to || start > from ? 'near' : undefined
    }
    /** Goes on in this frame while there is time. */
    const step = async (): Promise<void> => {
      const end = performance.now() + SLICE
      let next = grow()
      while (next === 'seen' && performance.now() < end) {
        await nextTick()
        if (performance.now() < end) next = grow()
      }
      frame = 0
      if (next === 'near') await afterInteractions()
      if (next) plan()
    }
    const begin = (): void => {
      if (!frame && !gone) frame = requestAnimationFrame(() => void step())
    }
    const plan = (): void => {
      if (shows()) begin()
      else if (!waits) {
        waits = true
        void untilAtRest().then(() => {
          waits = false
          begin()
        })
      }
    }
    const onScroll = (): void => {
      if (shows()) begin()
    }
    const update = (): void => {
      keys = props.items.map((item, index) => props.itemKey(item as never, index))
      place()
      if (told > keys.length) told = -1
      const [start, end] = range.value
      if (end > keys.length) range.value = [Math.min(start, keys.length), keys.length]
      // The first row comes with the list, so there is no empty picture.
      else if (!end && keys.length) range.value = [0, 1]
      plan()
    }
    update()
    watch(() => [props.items, props.items.length], () => {
      const before = keys[range.value[0]]
      update()
      // Rows that came in above keep what shows in its place.
      const now = before === undefined ? -1 : keys.indexOf(before)
      if (now > 0 && range.value[0] > 0 && now !== range.value[0]) {
        const [start, end] = range.value
        range.value = [now, Math.min(now + end - start, keys.length)]
      }
    }, { flush: 'sync' })

    let sizes: ResizeObserver | undefined
    const measure = (elements: readonly Element[]): void => {
      if (!scroller || !root.value || !shows()) return
      const usual = mean()
      const top = portTop(scroller) - root.value.getBoundingClientRect().top
      let shift = 0
      for (const target of elements) {
        const key = rows.get(target)
        const height = (target as HTMLElement).offsetHeight
        if (key === undefined || !height) continue
        const old = heights.get(key)
        if (old === height) continue
        heights.set(key, height)
        measured += height - (old ?? 0)
        const index = keys.indexOf(key)
        // A row above the window got another height: what shows stays in its place.
        if (index >= 0 && places[index + 1] <= top + 1) shift += height - (old ?? usual)
      }
      place()
      if (Math.abs(shift) >= 0.5) scroller.scrollTop += shift
      plan()
    }
    const follow = (key: RowKey) => (found: unknown): void => {
      const element = found && typeof found === 'object' && '$el' in found ? (found.$el as HTMLElement) : undefined
      if (!element) return
      if (rows.get(element) === key) return
      rows.set(element, key)
      sizes?.observe(element)
    }
    const forget = (vnode: VNode): void => {
      if (vnode.key !== null) stages.delete(vnode.key as RowKey)
      const element = vnode.el as Element | null
      if (!element) return
      rows.delete(element)
      sizes?.unobserve(element)
    }

    let stop: (() => void) | undefined
    onMounted(() => {
      const element = root.value
      if (!element) return
      scroller = findScroller(element)
      const target = scrollTarget(scroller)
      target.addEventListener('scroll', onScroll, { passive: true })
      window.addEventListener('resize', plan)
      stop = () => {
        target.removeEventListener('scroll', onScroll)
        window.removeEventListener('resize', plan)
      }
      sizes = new ResizeObserver((entries) => measure(entries.map(({ target }) => target)))
      for (const row of rows.keys()) sizes.observe(row)
      plan()
    })
    if (page) watch(page.active, (active) => active && void nextTick(() => measure([...rows.keys()])))
    onBeforeUnmount(() => {
      gone = true
      if (frame) cancelAnimationFrame(frame)
      stop?.()
      sizes?.disconnect()
    })
    expose({
      /** Brings a row to the top of the window. */
      scrollToIndex(index: number): void {
        if (!scroller || !root.value) return
        const top = portTop(scroller) - root.value.getBoundingClientRect().top
        scroller.scrollTop += places[between(index, 0, keys.length)] - top
        plan()
      },
    })

    return () => {
      const [start, end] = range.value
      const content = [
        h('div', { key: '<', class: 'vg-list-space', style: { height: `${places[start] ?? 0}px` } }),
        ...props.items.slice(start, end).map((item, offset) => {
          const key = keys[start + offset]
          let stage = stages.get(key)
          if (!stage) stages.set(key, (stage = shallowRef(0)))
          return h(ListRow, { key, stage, ref: follow(key), item, index: start + offset, gap: props.gap, onVnodeBeforeUnmount: forget }, slots)
        }),
        h('div', { key: '>', class: 'vg-list-space', style: { height: `${Math.max((places[keys.length] ?? 0) - (places[end] ?? 0), 0)}px` } }),
      ]
      return h(props.as as string, { ref: root, class: 'vg-list' }, content)
    }
  },
})
