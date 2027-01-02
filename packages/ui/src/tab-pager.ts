import { computed, defineComponent, h, nextTick, onBeforeUnmount, onMounted, type PropType, provide, shallowReactive, shallowRef, type SlotsType, watch } from 'vue'
import { useHeldUpdates } from './held-updates.js'
import { afterInteractions, beginInteraction } from './interactions.js'
import { findScroller, PAGE_SCOPE, portHeight, portTop, usePageScope } from './scroller.js'

export type TabKey = string | number

/** How long a page has to rest before the ones beside it get their content. */
const REST = 350
/** How many pages on each side of the open one show their placeholder. A swipe goes one page far. */
const NEAR = 2

/** One page of the pager. It tells the components in it whether they show. */
const PagerPage = defineComponent({
  name: 'PagerPage',
  props: { active: { type: Boolean, required: true } },
  setup(props, { slots }) {
    const outer = usePageScope()
    const scroller = outer?.scroller ?? shallowRef<HTMLElement | null>(null)
    const active = computed(() => props.active && outer?.active.value !== false)
    provide(PAGE_SCOPE, { active, scroller })
    useHeldUpdates(() => active.value)
    return () => slots.default?.()
  },
})

/**
 * Pages side by side. A finger moves them, and the engine takes them to the next one without any script.
 * All pages scroll with the box around the pager, and each one keeps its own place in it.
 * The pages beside the open one get their content while nothing moves, so a swipe finds them there.
 */
export const TabPager = defineComponent({
  name: 'TabPager',
  props: {
    keys: { type: Array as PropType<readonly TabKey[]>, required: true },
    modelValue: { type: [String, Number] as PropType<TabKey>, required: true },
    /** The height of what stays above the pages when the box around scrolls, such as a bar of tabs. */
    stickyTop: { type: Number, default: 0 },
    swipe: { type: Boolean, default: true },
    /** Makes the pages beside the open one before a swipe asks for them. */
    ahead: { type: Boolean, default: true },
  },
  emits: {
    'update:modelValue': (_key: TabKey) => true,
    /** The place between the pages while they move: 1.5 is between the second and the third one. */
    progress: (_place: number) => true,
  },
  slots: Object as SlotsType<{ default: { tab: TabKey; active: boolean }; placeholder: { tab: TabKey } }>,
  setup(props, { slots, emit }) {
    const pager = shallowRef<HTMLElement>()
    const pages = new Map<TabKey, HTMLElement>()
    /** A page that never was open nor beside an open one shows the placeholder. */
    const opened = shallowReactive(new Set<TabKey>([props.modelValue]))
    /** Nobody sees a page beside the open one in the frame in which the pager comes. */
    const settled = shallowRef(false)
    /** How far each page had gone past the top of the pager. */
    const places = new Map<TabKey, number>()
    /** The pages that stand at their own place for the motion. No state of Vue: the first frame of a swipe must not render. */
    const placed = new Set<TabKey>()
    let moving = false
    let endMotion: (() => void) | undefined
    const setMoving = (on: boolean): void => {
      moving = on
      if (on) endMotion ??= beginInteraction()
      else {
        placed.clear()
        endMotion?.()
        endMotion = undefined
      }
    }
    const index = (): number => Math.max(props.keys.indexOf(props.modelValue), 0)
    let scroller: HTMLElement | undefined
    let timer: ReturnType<typeof setTimeout> | undefined

    /** The width of a page. `clientWidth` has no fractions, and they add up from page to page. */
    const pageWidth = (element: HTMLElement): number => Math.max(element.getBoundingClientRect().width, 1)
    /** The place that a box at rest shows, or nothing between two pages. */
    const restsAt = (element: HTMLElement): number | undefined => {
      const width = pageWidth(element)
      const place = Math.round(element.scrollLeft / width)
      return Math.abs(element.scrollLeft - place * width) > 1 ? undefined : place
    }
    const past = (): number => (scroller && pager.value ? portTop(scroller) + props.stickyTop - pager.value.getBoundingClientRect().top : 0)
    let gone = 0
    const begin = (): void => {
      if (moving) return
      setMoving(true)
      gone = past()
      places.set(props.modelValue, Math.max(gone, 0))
      if (gone <= 0) for (const key of pages.keys()) if (key !== props.modelValue) places.delete(key)
    }
    /** Puts a page that comes into view where the user left it, below what stays at the top. */
    const putInPlace = (key: TabKey | undefined): void => {
      if (key === undefined || key === props.modelValue || placed.has(key)) return
      placed.add(key)
      const element = pages.get(key)
      if (element) element.style.transform = gone > 0 ? `translateY(${gone - (places.get(key) ?? 0)}px)` : ''
    }
    const putBack = (): void => {
      for (const key of placed) {
        const element = pages.get(key)
        if (element) element.style.transform = ''
      }
    }
    const finish = (): void => {
      clearTimeout(timer)
      const element = pager.value
      if (!element || !moving) return
      const place = restsAt(element)
      // Without a snap, such as for a finger that the system took away, it goes the rest of the way here.
      if (place === undefined) {
        const width = pageWidth(element)
        element.scrollTo({ left: Math.round(element.scrollLeft / width) * width, behavior: 'smooth' })
        return
      }
      const key = props.keys[place]
      gone = past()
      putBack()
      emit('progress', place)
      if (key !== undefined && key !== props.modelValue) {
        opened.add(key)
        emit('update:modelValue', key)
        const before = places.get(key) ?? 0
        void nextTick(() => {
          // The page has the height of the one that shows now, so the scroll range is right only here.
          if (gone > 0 && scroller) scroller.scrollTop += before - gone
          setMoving(false)
        })
      } else setMoving(false)
    }
    const onScroll = (): void => {
      const element = pager.value
      if (!element || !element.clientWidth) return
      const place = element.scrollLeft / pageWidth(element)
      if (!moving && Math.abs(place - index()) < 0.002) return
      begin()
      putInPlace(props.keys[Math.floor(place)])
      putInPlace(props.keys[Math.ceil(place)])
      emit('progress', place)
      clearTimeout(timer)
      // For a browser without `scrollend`.
      timer = setTimeout(() => {
        if (restsAt(element) !== undefined) finish()
      }, 160)
    }
    const show = (): void => {
      const element = pager.value
      if (!element) return
      const left = index() * pageWidth(element)
      if (Math.abs(element.scrollLeft - left) > 0.5) element.scrollTo({ left, behavior: 'instant' })
    }

    watch(() => props.modelValue, (key, old) => {
      const element = pager.value
      opened.add(key)
      if (!element || Math.round(element.scrollLeft / pageWidth(element)) === index()) return
      gone = past()
      places.set(old, Math.max(gone, 0))
      putBack()
      const place = gone > 0 ? places.get(key) ?? 0 : 0
      void nextTick(() => {
        show()
        emit('progress', index())
        if (gone > 0 && scroller) scroller.scrollTop += place - gone
        setMoving(false)
      })
    })
    watch(() => props.keys.join('\n'), () => void nextTick(() => show()))

    let rest: ReturnType<typeof setTimeout> | undefined
    const page = usePageScope()
    /** Makes one more page beside the open one, then waits again. */
    const makeAhead = async (): Promise<void> => {
      await afterInteractions()
      if (page?.active.value === false || moving) return
      const next = [1, -1].map((step) => props.keys[index() + step]).find((key) => key !== undefined && !opened.has(key))
      if (next === undefined) return
      opened.add(next)
      planAhead()
    }
    const planAhead = (): void => {
      clearTimeout(rest)
      if (props.ahead) rest = setTimeout(() => void makeAhead(), REST)
    }
    watch([() => props.modelValue, () => props.keys.length, () => page?.active.value], planAhead, { flush: 'post' })

    let room = 0
    /** A short page reaches to the end of the window too, so a swipe works also below its content. */
    const fill = (): void => {
      const element = pager.value
      if (!element || !scroller) return
      const height = portHeight(scroller)
      const end = scroller.firstElementChild ? parseFloat(getComputedStyle(scroller.firstElementChild).paddingBottom) || 0 : 0
      const top = element.getBoundingClientRect().top - portTop(scroller) + scroller.scrollTop
      const next = Math.floor(Math.max(height - top - end, height * 0.7))
      if (next === room) return
      room = next
      element.style.setProperty('--vg-pager-room', `${room}px`)
    }
    let sizes: ResizeObserver | undefined
    let alive = true
    onMounted(async () => {
      planAhead()
      // What follows looks at the layout, which would make a page that slides in late. Only another page than the first one cannot wait.
      if (index() === 0) await afterInteractions()
      const element = pager.value
      if (!alive || !element) return
      settled.value = true
      scroller = findScroller(element)
      let width = pageWidth(element)
      show()
      fill()
      element.addEventListener('scroll', onScroll)
      element.addEventListener('scrollend', finish)
      sizes = new ResizeObserver(() => {
        fill()
        if (pageWidth(element) === width) return
        width = pageWidth(element)
        show()
      })
      sizes.observe(element)
    })
    onBeforeUnmount(() => {
      alive = false
      clearTimeout(timer)
      clearTimeout(rest)
      endMotion?.()
      sizes?.disconnect()
    })

    return () => {
      const open = index()
      return h('div', { ref: pager, class: 'vg-pager', style: props.swipe ? undefined : { overflowX: 'hidden' } }, props.keys.map((tab, place) => {
        const active = tab === props.modelValue
        const near = settled.value && Math.abs(place - open) <= NEAR
        return h(
          'div',
          {
            key: tab,
            ref: (element) => void (element ? pages.set(tab, element as HTMLElement) : pages.delete(tab)),
            class: ['vg-pager-page', active && 'vg-pager-active'],
            'aria-hidden': active ? undefined : 'true',
          },
          opened.has(tab) ? [h(PagerPage, { active }, { default: () => slots.default?.({ tab, active }) })] : near ? slots.placeholder?.({ tab }) : undefined,
        )
      }))
    }
  },
})
