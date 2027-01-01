import { computed, defineComponent, h, nextTick, onBeforeUnmount, onMounted, type PropType, provide, shallowReactive, shallowRef, type SlotsType, watch } from 'vue'
import { findScroller, PAGE_SCOPE, portTop, usePageScope } from './scroller.js'

export type TabKey = string | number

/** One page of the pager. It tells the components in it whether they show. */
const PagerPage = defineComponent({
  name: 'PagerPage',
  props: { active: { type: Boolean, required: true } },
  setup(props, { slots }) {
    const outer = usePageScope()
    const scroller = outer?.scroller ?? shallowRef<HTMLElement | null>(null)
    provide(PAGE_SCOPE, { active: computed(() => props.active && outer?.active.value !== false), scroller })
    return () => slots.default?.()
  },
})

/**
 * Pages side by side. A finger moves them, and the engine takes them to the next one without any script.
 * All pages scroll with the box around the pager, and each one keeps its own place in it.
 */
export const TabPager = defineComponent({
  name: 'TabPager',
  props: {
    keys: { type: Array as PropType<readonly TabKey[]>, required: true },
    modelValue: { type: [String, Number] as PropType<TabKey>, required: true },
    /** The height of what stays above the pages when the box around scrolls, such as a bar of tabs. */
    stickyTop: { type: Number, default: 0 },
    swipe: { type: Boolean, default: true },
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
    /** Only a page that was open once has content. The others show the placeholder. */
    const opened = shallowReactive(new Set<TabKey>([props.modelValue]))
    /** How far each page had gone past the top of the pager. */
    const places = new Map<TabKey, number>()
    /** A class and no state of Vue: the first frame of a swipe must not render the pages again. */
    let moving = false
    const setMoving = (on: boolean): void => {
      moving = on
      pager.value?.classList.toggle('vg-pager-moving', on)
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
    /** Puts the other pages where the user left them, below what stays at the top. */
    const begin = (): void => {
      if (moving) return
      setMoving(true)
      const gone = past()
      places.set(props.modelValue, Math.max(gone, 0))
      for (const [key, element] of pages) {
        if (key === props.modelValue) continue
        if (gone <= 0) places.delete(key)
        element.style.transform = gone > 0 ? `translateY(${gone - (places.get(key) ?? 0)}px)` : ''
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
      const gone = past()
      for (const page of pages.values()) page.style.transform = ''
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
      const gone = past()
      places.set(old, Math.max(gone, 0))
      for (const page of pages.values()) page.style.transform = ''
      const place = gone > 0 ? places.get(key) ?? 0 : 0
      void nextTick(() => {
        show()
        emit('progress', index())
        if (gone > 0 && scroller) scroller.scrollTop += place - gone
        setMoving(false)
      })
    })
    watch(() => props.keys.join('\n'), () => void nextTick(() => show()))

    let sizes: ResizeObserver | undefined
    onMounted(() => {
      const element = pager.value
      if (!element) return
      scroller = findScroller(element)
      let width = pageWidth(element)
      show()
      element.addEventListener('scroll', onScroll)
      element.addEventListener('scrollend', finish)
      sizes = new ResizeObserver(() => {
        if (pageWidth(element) === width) return
        width = pageWidth(element)
        show()
      })
      sizes.observe(element)
    })
    onBeforeUnmount(() => {
      clearTimeout(timer)
      sizes?.disconnect()
    })

    return () =>
      h('div', { ref: pager, class: 'vg-pager', style: props.swipe ? undefined : { overflowX: 'hidden' } }, props.keys.map((tab) => {
        const active = tab === props.modelValue
        return h(
          'div',
          {
            key: tab,
            ref: (element) => void (element ? pages.set(tab, element as HTMLElement) : pages.delete(tab)),
            class: ['vg-pager-page', active && 'vg-pager-active'],
            'aria-hidden': active ? undefined : 'true',
          },
          opened.has(tab) ? [h(PagerPage, { active }, { default: () => slots.default?.({ tab, active }) })] : slots.placeholder?.({ tab }),
        )
      }))
  },
})
