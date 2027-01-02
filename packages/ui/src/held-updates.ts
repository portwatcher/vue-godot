import { type ComponentInternalInstance, getCurrentInstance, isVNode, nextTick, onBeforeUnmount, onMounted, type VNode, watch } from 'vue'
import { afterInteractions, untilAtRest } from './interactions.js'

/** The time in one frame for components that render late, in milliseconds. */
const SLICE = 5

const nextFrame = (): Promise<unknown> => new Promise((resolve) => requestAnimationFrame(resolve))

/**
 * Lets the components of a page that does not show wait with their renders. They come one after another while the app rests,
 * a few in each frame, or after the page shows again. Without this, an answer for a page that nobody sees stops the one that
 * the user scrolls. Call it in the `setup` of the component around the page.
 */
export function useHeldUpdates(shows: () => boolean): void {
  const root = getCurrentInstance()
  if (!root) return
  // Not `shows()` where a state changes: what runs then would depend on it.
  let showing = shows()
  const taken = new WeakSet<ComponentInternalInstance>()
  /** What waits, by the number of the component: a parent has a lower one than its children. */
  const held = new Map<number, { instance: ComponentInternalInstance; render: () => void }>()
  let works = false
  let wake: (() => void) | undefined

  const take = (instance: ComponentInternalInstance): void => {
    // One with an async `setup` has no render yet.
    if (!instance.effect || taken.has(instance)) return
    taken.add(instance)
    const { effect, uid } = instance
    const usual = effect.scheduler
    effect.scheduler = () => {
      if (showing || root.isUnmounted) return void usual?.()
      held.set(uid, { instance, render: () => usual?.() })
      void work()
    }
  }
  const visit = (vnode: VNode): void => {
    const { component, suspense, children } = vnode
    if (component) {
      take(component)
      // A component with an async `setup` has no content yet.
      if (component.subTree) visit(component.subTree)
    } else if (suspense) {
      if (suspense.activeBranch) visit(suspense.activeBranch)
    } else if (Array.isArray(children)) for (const child of children) if (isVNode(child)) visit(child)
  }
  const work = async (): Promise<void> => {
    if (works) return
    works = true
    while (held.size) {
      if (showing) await afterInteractions()
      else await Promise.race([untilAtRest(), new Promise<void>((resolve) => (wake = resolve))])
      await nextFrame()
      const end = performance.now() + SLICE
      do {
        const first = Math.min(...held.keys())
        const next = held.get(first)
        held.delete(first)
        if (!next || next.instance.isUnmounted) continue
        next.render()
        await nextTick()
        if (next.instance.subTree && !showing) visit(next.instance.subTree)
      } while (held.size && performance.now() < end)
    }
    works = false
  }
  const takeAll = (): void => {
    if (!showing && !root.isUnmounted) visit(root.subTree)
  }

  onMounted(takeAll)
  watch(shows, (shown) => {
    showing = shown
    if (shown) wake?.()
    else void untilAtRest().then(takeAll)
  }, { flush: 'sync' })
  onBeforeUnmount(() => {
    held.clear()
    wake?.()
  })
}
