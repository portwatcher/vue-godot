// v-hit-area: add a Control to the interactive area of its window.
//   <Panel v-hit-area></Panel>          the Control's rectangle
//   <Panel v-hit-area="6"></Panel>      plus 6 points of padding
//   <Panel v-hit-area="false"></Panel>  not part of the area
import type { Directive } from '@vue/runtime-core'
import { Control } from 'godot'
import { addHitArea } from './hitAreas.js'

const removers = new WeakMap<object, () => void>()

function apply(el: unknown, value: unknown): void {
  removers.get(el as object)?.()
  removers.delete(el as object)
  if (value === false || !el || !Control.is_instance(el)) return
  const padding = typeof value === 'number' ? value : undefined
  removers.set(el, addHitArea(el, padding))
}

export const vHitArea: Directive<unknown, number | boolean | undefined> = {
  mounted(el, binding) {
    apply(el, binding.value)
  },
  updated(el, binding) {
    if (binding.value !== binding.oldValue) apply(el, binding.value)
  },
  beforeUnmount(el) {
    removers.get(el as object)?.()
    removers.delete(el as object)
  },
}
