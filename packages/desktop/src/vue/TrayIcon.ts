// <TrayIcon> with a native menu, data-driven (`:menu`) or with children:
//   <TrayIcon icon="res://tray.png" tooltip="Demo">
//     <TrayMenuItem label="Show" @select="show"></TrayMenuItem>
//     <TrayMenuCheckbox label="Talk" v-model:checked="talk"></TrayMenuCheckbox>
//     <TrayMenuSeparator></TrayMenuSeparator>
//     <TraySubmenu label="More"><TrayMenuItem label="About"></TrayMenuItem></TraySubmenu>
//   </TrayIcon>
// Children render placeholder Nodes; their order in the tree is the menu order.
import {
  defineComponent,
  h,
  inject,
  markRaw,
  nextTick,
  onBeforeUnmount,
  onMounted,
  onUpdated,
  provide,
  shallowRef,
  watch,
} from '@vue/runtime-core'
import type { InjectionKey, PropType } from '@vue/runtime-core'
import { Node, Texture2D } from 'godot'
import type { TrayMenuItem as TrayMenuItemData } from '../tray/model.js'
import { createTrayIcon } from '../tray/tray.js'
import { holdAwake } from '../utils/wake.js'
import type { TrayClickEvent, TrayIcon as TrayIconHandle } from '../tray/tray.js'

interface MenuRegistry {
  set(node: Node, item: () => TrayMenuItemData): void
  delete(node: Node): void
  changed(): void
}

const MENU_REGISTRY_KEY: InjectionKey<MenuRegistry> = Symbol('vue-godot-tray-menu')

function nodeKey(node: Node): number {
  return Number(node.get_instance_id())
}

function placeholderRef(target: { value: Node | null }) {
  return (value: unknown) => {
    target.value = value && Node.is_instance(value) ? markRaw(value) : null
  }
}

function readChildren(container: Node, items: Map<number, () => TrayMenuItemData>): TrayMenuItemData[] {
  const result: TrayMenuItemData[] = []
  const count = Number(container.get_child_count())
  for (let index = 0; index < count; index++) {
    const child = container.get_child(index)
    if (!child) continue
    const item = items.get(nodeKey(child))
    if (!item) continue
    const value = item()
    result.push(value.type === 'submenu' ? { ...value, items: readChildren(child, items) } : value)
  }
  return result
}

export const TrayIcon = defineComponent({
  name: 'TrayIcon',
  props: {
    icon: { type: [String, Object] as PropType<string | Texture2D>, required: true },
    tooltip: { type: String, default: '' },
    /** Mark the icon as a macOS template image (feature `tray-template-icon`); ignored elsewhere. */
    template: { type: Boolean, default: false },
    /** Data-driven menu; when set, child menu components are ignored. */
    menu: { type: Array as PropType<readonly TrayMenuItemData[]>, default: undefined },
  },
  emits: {
    click: (_event: TrayClickEvent) => true,
    ready: (_tray: TrayIconHandle) => true,
    /** No tray on this platform (DeviceCapabilityError 'unsupported-platform'). */
    unsupported: (_error: unknown) => true,
  },
  setup(props, { emit, slots, expose }) {
    const container = shallowRef<Node | null>(null)
    const tray = shallowRef<TrayIconHandle | null>(null)
    const items = new Map<number, () => TrayMenuItemData>()
    let scheduled = false
    // The next tick runs with the next frame: keep the app out of idle until then.
    let syncHold: (() => void) | null = null
    expose({ tray })

    const sync = () => {
      scheduled = false
      syncHold?.()
      syncHold = null
      if (!tray.value) return
      tray.value.setMenu(props.menu ?? (container.value ? readChildren(container.value, items) : []))
    }
    const schedule = () => {
      if (scheduled) return
      scheduled = true
      syncHold ??= holdAwake()
      void nextTick(sync)
    }

    provide(MENU_REGISTRY_KEY, {
      set(node, item) {
        items.set(nodeKey(node), item)
        schedule()
      },
      delete(node) {
        items.delete(nodeKey(node))
        schedule()
      },
      changed: schedule,
    })

    onMounted(() => {
      try {
        tray.value = markRaw(
          createTrayIcon({
            icon: props.icon,
            tooltip: props.tooltip,
            template: props.template,
            onClick: (event) => emit('click', event),
          }),
        )
      } catch (error) {
        // A template must not fail where the platform has no tray (Linux, headless).
        console.warn(`[vue-godot/desktop] <TrayIcon> not shown: ${error instanceof Error ? error.message : String(error)}`)
        emit('unsupported', error)
        return
      }
      sync()
      emit('ready', tray.value)
    })
    onUpdated(schedule)
    watch(() => props.menu, schedule, { deep: true })
    watch(
      () => [props.icon, props.template] as const,
      ([icon, template], [prevIcon, prevTemplate]) => {
        if (!tray.value) return
        if (icon !== prevIcon) tray.value.setIcon(icon, { template })
        else if (template !== prevTemplate) tray.value.setTemplate(template)
      },
    )
    watch(
      () => props.tooltip,
      (tooltip) => tray.value?.setTooltip(tooltip),
    )
    onBeforeUnmount(() => {
      syncHold?.()
      syncHold = null
      tray.value?.dispose()
      tray.value = null
    })
    return () => h('Node', { ref: placeholderRef(container), name: 'TrayIcon' }, slots.default?.())
  },
})

function useMenuEntry(item: () => TrayMenuItemData) {
  const registry = inject(MENU_REGISTRY_KEY, null)
  const node = shallowRef<Node | null>(null)
  let registered: Node | null = null
  onMounted(() => {
    if (registry && node.value) {
      registered = node.value
      registry.set(registered, item)
    }
  })
  onUpdated(() => registry?.changed())
  watch(item, () => registry?.changed(), { deep: true })
  onBeforeUnmount(() => {
    if (registry && registered) registry.delete(registered)
  })
  return node
}

export const TrayMenuItem = defineComponent({
  name: 'TrayMenuItem',
  props: {
    label: { type: String, required: true },
    enabled: { type: Boolean, default: true },
    accelerator: { type: String, default: undefined },
  },
  emits: { select: () => true },
  setup(props, { emit }) {
    const node = useMenuEntry(() => ({
      label: props.label,
      enabled: props.enabled,
      accelerator: props.accelerator,
      onSelect: () => emit('select'),
    }))
    return () => h('Node', { ref: placeholderRef(node) })
  },
})

export const TrayMenuCheckbox = defineComponent({
  name: 'TrayMenuCheckbox',
  props: {
    label: { type: String, required: true },
    checked: { type: Boolean, default: false },
    enabled: { type: Boolean, default: true },
    accelerator: { type: String, default: undefined },
  },
  emits: { 'update:checked': (_checked: boolean) => true, change: (_checked: boolean) => true },
  setup(props, { emit }) {
    const node = useMenuEntry(() => ({
      type: 'checkbox',
      label: props.label,
      checked: props.checked,
      enabled: props.enabled,
      accelerator: props.accelerator,
      onChange: (checked: boolean) => {
        emit('update:checked', checked)
        emit('change', checked)
      },
    }))
    return () => h('Node', { ref: placeholderRef(node) })
  },
})

export const TrayMenuSeparator = defineComponent({
  name: 'TrayMenuSeparator',
  setup() {
    const node = useMenuEntry(() => ({ type: 'separator' }))
    return () => h('Node', { ref: placeholderRef(node) })
  },
})

export const TraySubmenu = defineComponent({
  name: 'TraySubmenu',
  props: {
    label: { type: String, required: true },
    enabled: { type: Boolean, default: true },
  },
  setup(props, { slots }) {
    const node = useMenuEntry(() => ({ type: 'submenu', label: props.label, enabled: props.enabled, items: [] }))
    return () => h('Node', { ref: placeholderRef(node) }, slots.default?.())
  },
})
