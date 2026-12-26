// Hot updates of Vue components, as the development server sends them.
import type { Component } from 'vue'
import { assert } from './screen-3d-world'

interface HotUpdates {
  createRecord(id: string, component: Component): boolean
  reload(id: string, component: Component): void
}

/** What Vue has for them in development mode. */
export function hotUpdates(): HotUpdates {
  const hot = (globalThis as { __VUE_HMR_RUNTIME__?: HotUpdates }).__VUE_HMR_RUNTIME__
  assert(hot, 'Vue is not in development mode')
  return hot
}

export type HotComponent = Component & { __hmrId: string }
