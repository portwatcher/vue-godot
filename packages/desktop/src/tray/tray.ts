// Tray / status-bar icon with a native menu (DisplayServer status indicator +
// NativeMenu). macOS and Windows; Linux has no status indicator in Godot.
import { DisplayServer, Image, ImageTexture, NativeMenu, RID, ResourceLoader, Texture2D } from 'godot'
import { createDeviceCapabilityError } from '@vue-godot/device'
import { nativeDesktop } from '../native/bridge.js'
import { godotKeyForAccelerator, parseAccelerator } from '../platform/accelerator.js'
import { currentDesktopPlatform } from '../platform/os.js'
import { scheduler } from '../utils/scheduler.js'
import { holdAwake } from '../utils/wake.js'
import { findItem, itemPath, itemType, menuSignature } from './model.js'
import type { TrayMenuCheckboxItem, TrayMenuItem, TrayMenuSubmenuItem, TrayMenuActionItem } from './model.js'

export interface TrayClickEvent {
  /** Godot MouseButton value (1 left, 2 right, 3 middle). */
  button: number
  position: { x: number; y: number }
}

export interface TrayIconOptions {
  /** A Texture2D, a res:// resource path, or an image file path. */
  icon: Texture2D | string
  tooltip?: string
  /**
   * Mark the tray icon as a macOS template image so the system tints its alpha
   * channel for light and dark menu bars (requires native feature
   * `tray-template-icon`); 2x bitmaps (e.g. 36x36 or 44x44 px) receive their
   * logical point size. Ignored on other platforms.
   */
  template?: boolean
  menu?: readonly TrayMenuItem[]
  /**
   * Called on a click on the icon. On macOS a click opens the menu when one
   * is set and this callback is not called; on Windows the right button
   * opens the menu and other buttons call it.
   */
  onClick?: (event: TrayClickEvent) => void
}

export interface TrayIcon {
  readonly id: number
  setMenu(menu: readonly TrayMenuItem[]): void
  setIcon(icon: Texture2D | string, options?: { template?: boolean }): void
  setTemplate(template: boolean): void
  setTooltip(tooltip: string): void
  /** The menu items as last set (for tests and dev tools). */
  readonly menu: readonly TrayMenuItem[]
  /** Run the action of the item at `path` (e.g. "0", "2/1"), as a menu click does. */
  activate(path: string): void
  dispose(): void
}

export function isTraySupported(): boolean {
  try {
    return DisplayServer.has_feature(DisplayServer.Feature.FEATURE_STATUS_INDICATOR)
  } catch {
    return false
  }
}

function loadIcon(icon: Texture2D | string): Texture2D {
  if (typeof icon !== 'string') return icon
  if (icon.startsWith('res://') || icon.startsWith('uid://')) {
    const resource: unknown = ResourceLoader.load(icon)
    if (resource && Texture2D.is_instance(resource)) return resource
  }
  const image = Image.load_from_file(icon)
  if (!image) throw new Error(`Cannot load tray icon "${icon}"`)
  return ImageTexture.create_from_image(image)
}

/** How long a tray click or menu action keeps the app out of idle (ms). */
const INTERACTION_HOLD_MS = 1000
let templateLookupSeq = 0

export function createTrayIcon(options: TrayIconOptions): TrayIcon {
  if (!isTraySupported()) {
    throw createDeviceCapabilityError('unsupported-platform', 'tray', {
      message: `Tray icons are not available with the ${String(DisplayServer.get_name())} display server.`,
    })
  }
  const isMac = currentDesktopPlatform() === 'macos'
  let items: readonly TrayMenuItem[] = []
  let signature = ''
  let rootMenu: RID | null = null
  let submenus: RID[] = []
  let pendingRebuild = false
  let disposed = false
  // Keeps the power policy active while a menu change waits for the menu to close.
  let rebuildHold: (() => void) | null = null
  // Keeps it active from the moment the menu opens until a second after it closes.
  let menuHold: (() => void) | null = null
  // A tray action usually changes app state (and so the menu): stay active meanwhile.
  const holdAfterInteraction = () => {
    const release = holdAwake()
    scheduler().after(INTERACTION_HOLD_MS, release)
  }
  const releaseMenuHold = () => {
    menuHold?.()
    menuHold = null
  }
  // While the menu has not closed: check again later. An open callback with no
  // menu shown after it (the platform may ask for an update without opening)
  // releases the hold here instead of keeping the app awake.
  const checkMenuHold = () => {
    if (!menuHold) return
    if (rootMenu && NativeMenu.is_opened(rootMenu)) scheduler().after(INTERACTION_HOLD_MS, checkMenuHold)
    else releaseMenuHold()
  }
  // The native menu's open callback runs however the menu opens: a click on
  // the icon, Accessibility (VoiceOver) or the keyboard. On macOS a click on
  // an icon with a menu opens the menu and never reaches the click callback.
  const onMenuOpen = () => {
    if (disposed || menuHold) return
    menuHold = holdAwake()
    scheduler().after(INTERACTION_HOLD_MS, checkMenuHold)
  }
  const onMenuClose = () => {
    if (pendingRebuild) scheduler().nextFrame(rebuild)
    if (!menuHold) return
    // Stay active a second longer, so what the menu choice changes applies at once.
    const release = menuHold
    menuHold = null
    scheduler().after(INTERACTION_HOLD_MS, release)
  }
  let onClick = options.onClick
  let currentTooltip = options.tooltip ?? ''
  let template = options.template === true

  const id = Number(
    DisplayServer.create_status_indicator(loadIcon(options.icon), currentTooltip, (...args: unknown[]) => {
      holdAfterInteraction()
      const position = (args[1] ?? {}) as { x?: unknown; y?: unknown }
      onClick?.({ button: Number(args[0]), position: { x: Number(position.x ?? 0), y: Number(position.y ?? 0) } })
    }),
  )

  const applyTemplate = () => {
    if (disposed || !isMac || !nativeDesktop.hasFeature('tray-template-icon')) return
    let rect: { x: number; y: number; width: number; height: number } | undefined
    try {
      const indicatorRect = DisplayServer.status_indicator_get_rect(id)
      if (indicatorRect) {
        rect = {
          x: Number(indicatorRect.position.x),
          y: Number(indicatorRect.position.y),
          width: Number(indicatorRect.size.x),
          height: Number(indicatorRect.size.y),
        }
      }
    } catch {
      rect = undefined
    }
    let displayScale: number | undefined
    try {
      const scale = Number(DisplayServer.screen_get_max_scale())
      if (Number.isFinite(scale) && scale > 0) displayScale = scale
    } catch {
      displayScale = undefined
    }
    // Try the current non-empty tooltip first so frequent setIcon() updates on an
    // unambiguous tray icon never churn AppKit's tooltip tracking rects. Fall back
    // to a synchronous unique sentinel tooltip when the tooltip is empty or native
    // lookup reports ambiguous/not-found, and restore in finally if still alive.
    if (currentTooltip !== '') {
      const direct = nativeDesktop.setStatusIndicatorTemplate({
        template,
        tooltip: currentTooltip,
        rect,
        displayScale,
      })
      if (direct.ok || (direct.error !== 'ambiguous' && direct.error !== 'not-found')) return
    }
    if (disposed) return
    const sentinel = `__vgd_tray_${id}_${++templateLookupSeq}__`
    DisplayServer.status_indicator_set_tooltip(id, sentinel)
    try {
      nativeDesktop.setStatusIndicatorTemplate({
        template,
        tooltip: sentinel,
        rect,
        displayScale,
      })
    } finally {
      if (!disposed) DisplayServer.status_indicator_set_tooltip(id, currentTooltip)
    }
  }
  if (template) applyTemplate()

  const run = (path: string) => {
    const item = findItem(items, path)
    if (!item) return
    holdAfterInteraction()
    switch (itemType(item)) {
      case 'checkbox': {
        const checkbox = item as TrayMenuCheckboxItem
        checkbox.onChange?.(!checkbox.checked)
        break
      }
      case 'item':
        ;(item as TrayMenuActionItem).onSelect?.()
        break
      default:
        break
    }
  }

  const accelerator = (text: string | undefined): number => {
    if (!text) return 0
    try {
      return godotKeyForAccelerator(parseAccelerator(text, isMac))
    } catch {
      return 0
    }
  }

  const fill = (menu: RID, level: readonly TrayMenuItem[], path: number[]) => {
    level.forEach((item, index) => {
      const tag = itemPath([...path, index])
      const callback = (selectedTag: unknown) => run(String(selectedTag ?? tag))
      switch (itemType(item)) {
        case 'separator':
          NativeMenu.add_separator(menu)
          break
        case 'checkbox': {
          const checkbox = item as TrayMenuCheckboxItem
          const position = NativeMenu.add_check_item(menu, checkbox.label, callback, callback, tag, accelerator(checkbox.accelerator))
          NativeMenu.set_item_checked(menu, position, checkbox.checked)
          if (checkbox.enabled === false) NativeMenu.set_item_disabled(menu, position, true)
          break
        }
        case 'submenu': {
          const submenu = item as TrayMenuSubmenuItem
          const child = NativeMenu.create_menu()
          submenus.push(child)
          fill(child, submenu.items, [...path, index])
          const position = NativeMenu.add_submenu_item(menu, submenu.label, child, tag)
          if (submenu.enabled === false) NativeMenu.set_item_disabled(menu, position, true)
          break
        }
        default: {
          const action = item as TrayMenuActionItem
          const position = NativeMenu.add_item(menu, action.label, callback, callback, tag, accelerator(action.accelerator))
          if (action.enabled === false) NativeMenu.set_item_disabled(menu, position, true)
        }
      }
    })
  }

  const freeSubmenus = () => {
    for (const menu of submenus) NativeMenu.free_menu(menu)
    submenus = []
  }

  const rebuild = () => {
    pendingRebuild = false
    rebuildHold?.()
    rebuildHold = null
    if (disposed) return
    if (items.length === 0) {
      if (rootMenu) {
        // An empty RID detaches the menu from the indicator.
        DisplayServer.status_indicator_set_menu(id, new RID())
        NativeMenu.free_menu(rootMenu)
        rootMenu = null
      }
      freeSubmenus()
      return
    }
    if (!rootMenu) {
      rootMenu = NativeMenu.create_menu()
      NativeMenu.set_popup_open_callback(rootMenu, onMenuOpen)
      NativeMenu.set_popup_close_callback(rootMenu, onMenuClose)
      DisplayServer.status_indicator_set_menu(id, rootMenu)
    }
    NativeMenu.clear(rootMenu)
    freeSubmenus()
    fill(rootMenu, items, [])
  }

  const tray: TrayIcon = {
    id,
    get menu() {
      return items
    },
    setMenu(menu) {
      if (disposed) return
      items = menu
      const next = menuSignature(menu)
      if (next === signature) return
      signature = next
      // Rebuilding an open menu disturbs it: wait until it closes.
      if (rootMenu && NativeMenu.is_opened(rootMenu)) {
        pendingRebuild = true
        rebuildHold ??= holdAwake()
        return
      }
      rebuild()
    },
    setIcon(icon, iconOptions) {
      if (disposed) return
      const texture = loadIcon(icon)
      const hadTemplate = template
      if (iconOptions?.template !== undefined) template = iconOptions.template === true
      DisplayServer.status_indicator_set_icon(id, texture)
      if (template || hadTemplate) applyTemplate()
    },
    setTemplate(enabled) {
      if (disposed) return
      template = enabled === true
      applyTemplate()
    },
    setTooltip(tooltip) {
      if (disposed) return
      currentTooltip = tooltip
      DisplayServer.status_indicator_set_tooltip(id, tooltip)
    },
    activate(path) {
      if (disposed) return
      run(path)
    },
    dispose() {
      if (disposed) return
      disposed = true
      onClick = undefined
      rebuildHold?.()
      rebuildHold = null
      releaseMenuHold()
      DisplayServer.delete_status_indicator(id)
      if (rootMenu) NativeMenu.free_menu(rootMenu)
      rootMenu = null
      freeSubmenus()
    },
  }
  if (options.menu) tray.setMenu(options.menu)
  return tray
}
