import { type ComputedRef, inject, type InjectionKey, type ShallowRef } from 'vue'

/** What a page of `NavigationStack` or `TabPager` tells the components in it. */
export interface PageScope {
  /** Whether the page shows and no other one covers it. */
  readonly active: ComputedRef<boolean>
  /** The box that scrolls the page. */
  readonly scroller: Readonly<ShallowRef<HTMLElement | null>>
}

export const PAGE_SCOPE: InjectionKey<PageScope> = Symbol('vue-godot-page')

/** The page that the component is in, or nothing outside of a stack. */
export function usePageScope(): PageScope | undefined {
  return inject(PAGE_SCOPE, undefined)
}

/** The closest box around an element that the user can scroll up and down, else the one of the document. */
export function findScroller(element: Element): HTMLElement {
  for (let up = element.parentElement; up; up = up.parentElement) {
    if (up === document.body || up === document.documentElement) break
    if (/^(auto|scroll)$/.test(getComputedStyle(up).overflowY)) return up
  }
  return (document.scrollingElement ?? document.documentElement) as HTMLElement
}

/** Scroll events of the document arrive at the window. */
export function scrollTarget(scroller: HTMLElement): HTMLElement | Window {
  return scroller === document.documentElement ? window : scroller
}

/** The place in the window where the content of a scroll box starts to show. */
export function portTop(scroller: HTMLElement): number {
  return scroller === document.documentElement ? 0 : scroller.getBoundingClientRect().top
}

export function portHeight(scroller: HTMLElement): number {
  return scroller === document.documentElement ? window.innerHeight : scroller.clientHeight
}

/** Names the box that `window.scrollY` is about. Only `@vue-godot/dom` lets an app do that. */
export function setPageScroller(scroller: HTMLElement | null): void {
  Reflect.set(document, 'scrollingElement', scroller)
}
