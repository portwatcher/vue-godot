// Entry of the Vue bundle: the built renderer of @vue-godot/runtime-tscn,
// Vue's runtime core, the repository's `godot` mock (alias) and the virtual
// list helper of @vue-godot/html.
import { createApp } from '../../../packages/runtime-tscn/dist/index.js'
import { h, nextTick, ref } from '@vue/runtime-core'
import { Node } from 'godot'
import { resolveVirtualListRange } from '../../../packages/html/src/utils/virtualList.ts'

globalThis.__vue = {
  createApp,
  h,
  nextTick,
  ref,
  Node,
  resolveVirtualListRange,
}
