import { defineComponent, h, onBeforeUnmount, onMounted, type PropType, shallowRef } from 'vue'
import { ActivityIndicator } from './controls.js'
import { followDrag } from './gesture.js'
import { afterInteractions } from './interactions.js'
import { animate } from './motion.js'
import { findScroller, scrollTarget } from './scroller.js'

/** The way of the spinner at which the release refreshes. */
const TRIGGER = 72
const LONGEST = 120
const EASING = 'cubic-bezier(0.2, 0.8, 0.3, 1)'
/** A spinner that goes away at once looks like a fault. */
const SHORTEST = 450

/** The spinner follows the finger less and less, as on a phone. */
const pulled = (way: number): number => LONGEST * (1 - Math.exp(-Math.max(way, 0) / (LONGEST * 1.6)))

/** Pull down at the top of a page to load it again. Put it in the content of the box that scrolls. */
export const RefreshControl = defineComponent({
  name: 'RefreshControl',
  props: {
    refresh: { type: Function as PropType<() => unknown>, required: true },
    disabled: { type: Boolean, default: false },
    /** Where the spinner comes from: the height of a bar over the top of the page. */
    offset: { type: Number, default: 0 },
    label: { type: String, default: 'Refreshing' },
  },
  setup(props, { slots }) {
    const anchor = shallowRef<HTMLElement>()
    const spinner = shallowRef<HTMLElement>()
    const busy = shallowRef(false)
    const ready = shallowRef(false)
    const stops: (() => void)[] = []
    let alive = true

    const put = (way: number): void => {
      const element = spinner.value
      if (!element) return
      element.style.transition = ''
      element.style.transform = `translateY(${way}px) rotate(${way * 2.4}deg)`
      element.style.opacity = String(Math.min(way / (TRIGGER * 0.6), 1))
      ready.value = way >= TRIGGER
    }
    const hide = (): Promise<void> => animate([{ element: spinner.value, transform: 'translateY(0px) rotate(0deg)', opacity: '0' }], 220, EASING)
    const load = async (): Promise<void> => {
      busy.value = true
      const since = performance.now()
      void animate([{ element: spinner.value, transform: `translateY(${TRIGGER}px) rotate(0deg)`, opacity: '1' }], 180, EASING)
      try {
        await props.refresh()
      } catch (error) {
        console.error(error)
      }
      await new Promise((done) => setTimeout(done, Math.max(SHORTEST - (performance.now() - since), 0)))
      if (!alive) return
      await hide()
      busy.value = false
      ready.value = false
    }

    onMounted(async () => {
      // The look at the styles would make a page that slides in late. Nobody pulls it before it is there.
      await afterInteractions()
      const element = anchor.value
      if (!alive || !element) return
      const scroller = findScroller(element)
      let top: boolean | undefined
      // At the top, a finger that goes down belongs to this control, and one that goes up still scrolls.
      const allow = (): void => {
        const now = scroller.scrollTop <= 0
        if (now === top) return
        top = now
        scroller.classList.toggle('vg-refresh-top', now)
      }
      allow()
      const target = scrollTarget(scroller)
      target.addEventListener('scroll', allow, { passive: true })
      stops.push(
        () => target.removeEventListener('scroll', allow),
        () => scroller.classList.remove('vg-refresh-top'),
        followDrag(scroller, {
          start: ({ x, y }, event) => !props.disabled && !busy.value && event.pointerType !== 'mouse' && scroller.scrollTop <= 0 && y > Math.abs(x) * 1.2,
          move: ({ y }) => put(pulled(y)),
          end: ({ y }, cancelled) => void (!cancelled && pulled(y) >= TRIGGER ? load() : hide()),
        }),
      )
    })
    onBeforeUnmount(() => {
      alive = false
      for (const stop of stops) stop()
    })

    return () => [
      h('div', { ref: anchor, class: 'vg-refresh', style: { '--vg-refresh-offset': `${props.offset}px` } }, [
        h('div', { ref: spinner, class: ['vg-refresh-spinner', ready.value && 'vg-refresh-ready'], role: busy.value ? 'status' : undefined, 'aria-label': busy.value ? props.label : undefined, 'aria-hidden': busy.value ? undefined : 'true' }, [
          h(ActivityIndicator, { spinning: busy.value, size: 22 }),
        ]),
      ]),
      slots.default?.(),
    ]
  },
})
