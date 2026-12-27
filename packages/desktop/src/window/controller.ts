// DesktopWindow: one OS window (the main window or a Godot Window node with
// embed_subwindows=false) with desktop behaviour on top of Godot's flags.
import { DisplayServer, Node, Vector2i, Window } from 'godot'
import { nativeDesktop, readSpacePlacementResult } from '../native/bridge.js'
import { activateApp } from '../platform/app.js'
import { getSceneTree, scheduler } from '../utils/scheduler.js'
import { connectSignal } from '../utils/signals.js'
import {
  NO_WINDOW_INSETS,
  anchorFraction,
  anchoredFrame,
  clampFrame,
  frameToPixels,
  framesEqual,
  pixelsToFrame,
  resolveFrame,
  restoreFrame,
  screenByIndex,
  screenKey,
} from './geometry.js'
import type { DesktopWindowFrame, DesktopWindowInsets, DesktopWindowPosition, Size, WindowAnchor } from './geometry.js'
import { createKeyboardFocusController } from './keyboard.js'
import type { KeyboardFocusController, KeyboardFocusMode } from './keyboard.js'
import {
  displayServerName,
  displayWindowInsets,
  isDisplayWindowExpanded,
  isDisplayWindowMinimized,
  listScreens,
} from './screens.js'
import { warnDesktopSettings } from './settings.js'
import { getDefaultWindowStateStore } from './state-store.js'
import type { WindowStateStore } from './state-store.js'

export interface DesktopWindowFlags {
  transparent?: boolean
  borderless?: boolean
  alwaysOnTop?: boolean
  /**
   * Keyboard focus:
   * - `normal` (default): an ordinary window.
   * - `never`: never becomes the key window (WINDOW_FLAG_NO_FOCUS).
   * - `on-demand`: never takes the focus, except while a text field in it is
   *   being edited; then the focus goes back to the app the user came from.
   */
  focus?: KeyboardFocusMode
  /** Show on every Space and over full-screen apps (macOS, add-on). */
  allSpaces?: boolean
  resizable?: boolean
}

export interface DesktopWindowOptions extends DesktopWindowFlags {
  title?: string
  /** Size in points. */
  size?: Size
  position?: DesktopWindowPosition
  /** Distance in points from the usable-area edge for corner positions. */
  margin?: number
  /** `points` (default): content_scale_factor follows the screen, Controls are laid out in points. */
  contentScale?: 'points' | 'pixels'
  /**
   * Key under which the screen and the frame are remembered. `size` is then the first size of a window that the user can
   * resize, and stays the size of one without borders or with `resizable: false`.
   */
  remember?: string
  rememberStore?: WindowStateStore
  visible?: boolean
  /** Stop processing the window content while it is hidden. */
  pauseWhenHidden?: boolean
  /** Nodes to pause (default: the Window node, or nothing for the main window). */
  pauseTargets?: readonly Node[]
}

export interface DesktopWindowResizeOptions {
  /** The point that stays in place. Default `top-left`. */
  anchor?: WindowAnchor
  /** Move the result into the screen's usable area. Default true. */
  keepOnScreen?: boolean
}

export interface DesktopWindow {
  readonly node: Window
  readonly isMain: boolean
  /** DisplayServer window ID, -1 while the OS window does not exist. */
  readonly id: number
  /** Native window handle (NSWindow*, HWND, X11 Window), 0 while the OS window does not exist. */
  readonly handle: number
  readonly visible: boolean
  readonly keyboard: KeyboardFocusController
  show(options?: { activate?: boolean }): void
  hide(): void
  getFrame(): DesktopWindowFrame
  setFrame(frame: Partial<DesktopWindowFrame>): void
  /**
   * New size in points with the anchor point kept where it is (for a desktop
   * pet: `bottom`, its feet). With the add-on (macOS, feature
   * `anchored-resize`) size and position change in one frame change;
   * elsewhere size, then position. Returns the new frame.
   */
  resize(size: Size, options?: DesktopWindowResizeOptions): DesktopWindowFrame
  setFlags(flags: DesktopWindowFlags): void
  /** Start moving the window with the mouse (call on a mouse press). */
  startDrag(): void
  onVisibilityChange(handler: (visible: boolean) => void): () => void
  /**
   * Called with the native handle each time the OS window is made anew
   * (Godot makes a new one at every show of a window other than the main one).
   */
  onNativeWindow(handler: (handle: number) => void): () => void
  dispose(): void
}

const PROCESS_MODE_INHERIT = 0
const PROCESS_MODE_DISABLED = 4
const WINDOW_FEATURE_DRAG = DisplayServer.Feature.FEATURE_WINDOW_DRAG

function rootWindow(): Window {
  const tree = getSceneTree()
  const root: unknown = tree?.root
  if (!root || !Window.is_instance(root)) throw new Error('@vue-godot/desktop needs a running SceneTree')
  return root
}

class DesktopWindowController implements DesktopWindow {
  readonly node: Window
  readonly isMain: boolean
  readonly keyboard: KeyboardFocusController
  private options: DesktopWindowOptions
  private flags: DesktopWindowFlags = {}
  private hiddenNatively = false
  private disposed = false
  /** Hide and show that only replace the native window (no visibility events). */
  private replacingNativeWindow = false
  private warnedPlacement = false
  private readonly listeners = new Set<(visible: boolean) => void>()
  private readonly nativeWindowListeners = new Set<(handle: number) => void>()
  private lastNativeHandle = 0
  private readonly cleanups: Array<() => void> = []
  private lastSaved: DesktopWindowFrame | null = null
  /** The window got its frame before it was there, so nobody knew the height of its title bar. */
  private fitsWhenShown = false
  private savedProcessModes = new Map<Node, number>()

  constructor(node: Window, isMain: boolean, options: DesktopWindowOptions) {
    this.node = node
    this.isMain = isMain
    this.options = { ...options }
    this.keyboard = createKeyboardFocusController(this)
    this.cleanups.push(() => this.keyboard.dispose())
    this.cleanups.push(
      connectSignal(node.visibility_changed, () => {
        if (!this.isMain && !this.replacingNativeWindow) this.afterVisibilityChange(node.visible)
      }),
    )
    this.cleanups.push(
      nativeDesktop.connect('window_space_placement', (handle: number, value: unknown) =>
        this.onSpacePlacement(Number(handle), value),
      ),
    )
  }

  /**
   * The add-on could not order an all-Spaces window onto the active Space
   * (macOS keeps a window that Godot made while the app had the regular
   * policy off another app's full-screen Space). `recreate`: Godot makes a new
   * native window now, under the accessory policy the add-on switched to;
   * `failed`: macOS kept it off, said once in the log.
   */
  private onSpacePlacement(handle: number, value: unknown): void {
    if (this.disposed || handle === 0 || handle !== this.handle) return
    const placement = readSpacePlacementResult(value)
    if (placement.status === 'recreate') {
      this.replaceNativeWindow()
    } else if (placement.status === 'failed' && !this.warnedPlacement) {
      this.warnedPlacement = true
      console.warn(
        `[vue-godot/desktop] macOS kept the all-Spaces window "${this.node.title}" off the active Space ` +
          `(another app's full-screen Space) after ${placement.attempts} tries` +
          `${placement.accessorySwitch ? ' and a switch to the accessory policy' : ''}. ` +
          'Show it while the app has the accessory policy (setAccessoryMode(true)); see "All Spaces" in the README.',
      )
    }
  }

  /** Godot destroys the native window on hide and makes a new one on show. */
  private replaceNativeWindow(): void {
    if (this.isMain || !this.node.visible) return
    this.replacingNativeWindow = true
    try {
      this.node.hide()
      this.makeNativeWindow()
    } finally {
      this.replacingNativeWindow = false
    }
    this.applyNativeWindowStyle()
  }

  /**
   * Show the Window node, which makes a new native window. macOS decides at
   * that first order-in whether an all-Spaces window may join another app's
   * full-screen Space; the add-on switches a regular, inactive app to the
   * accessory policy first (and back once the window is placed).
   */
  private makeNativeWindow(): void {
    if (this.flags.allSpaces && nativeDesktop.hasFeature('all-spaces')) nativeDesktop.prepareAllSpacesShow()
    this.node.show()
  }

  get id(): number {
    try {
      return Number(this.node.get_window_id())
    } catch {
      return -1
    }
  }

  get handle(): number {
    const id = this.id
    if (id < 0) return 0
    try {
      return Number(DisplayServer.window_get_native_handle(DisplayServer.HandleType.WINDOW_HANDLE, id))
    } catch {
      return 0
    }
  }

  get visible(): boolean {
    return this.isMain ? !this.hiddenNatively && this.node.visible : this.node.visible
  }

  /** Apply all options; used once at creation. */
  initialize(): void {
    const options = this.options
    if (options.title !== undefined) this.node.title = options.title
    this.applyFlags(options)
    const screens = listScreens()
    const saved = options.remember
      ? (options.rememberStore ?? getDefaultWindowStateStore()).load(options.remember)
      : null
    if (saved) {
      const frame = this.userCanResize() ? saved : { ...saved, ...(options.size ?? {}) }
      this.placeOnScreen((insets) => restoreFrame(frame, screens, insets))
    } else if (options.size || options.position) {
      const size = options.size ?? this.currentSizeInPoints()
      this.placeOnScreen((insets) => resolveFrame(screens, size, options.position ?? 'center', options.margin ?? 0, insets))
    } else {
      this.applyContentScale(this.getFrame().screen)
    }
    if (options.remember) {
      this.lastSaved = this.getFrame()
      this.cleanups.push(scheduler().every(1000, () => this.saveFrameIfMoved()))
    }
  }

  /** Without borders there is no edge to take. */
  private userCanResize(): boolean {
    return !this.node.borderless && !this.node.unresizable
  }

  private insets(): DesktopWindowInsets | null {
    return this.node.borderless ? NO_WINDOW_INSETS : displayWindowInsets(this.id)
  }

  /** Apply a frame that leaves room for the title bar and the borders. */
  private placeOnScreen(frameFor: (insets: DesktopWindowInsets) => DesktopWindowFrame): void {
    const insets = this.insets()
    this.fitsWhenShown = insets === null
    this.applyFrame(frameFor(insets ?? NO_WINDOW_INSETS))
  }

  /** The room that placeOnScreen() could not leave before there was a window. */
  private fitShownWindow(): void {
    const insets = this.fitsWhenShown ? this.insets() : null
    if (!insets) return
    this.fitsWhenShown = false
    const frame = this.getFrame()
    const fitting = clampFrame(frame, screenByIndex(listScreens(), frame.screen), insets)
    if (framesEqual(fitting, frame)) return
    this.applyFrame(fitting)
    // The user did not move it.
    if (this.lastSaved && framesEqual(this.lastSaved, frame)) this.lastSaved = this.getFrame()
  }

  private currentSizeInPoints(): Size {
    const frame = this.getFrame()
    return { width: frame.width, height: frame.height }
  }

  private applyFlags(flags: DesktopWindowFlags): void {
    const merged = { ...this.flags, ...flags }
    const focus: KeyboardFocusMode = merged.focus ?? 'normal'
    if (merged.transparent !== undefined) {
      warnDesktopSettings({ transparent: merged.transparent, rootTransparent: this.isMain && merged.transparent })
      this.node.transparent = merged.transparent
      this.node.transparent_bg = merged.transparent
    }
    if (merged.borderless !== undefined) this.node.borderless = merged.borderless
    if (merged.alwaysOnTop !== undefined) this.node.always_on_top = merged.alwaysOnTop
    if (merged.resizable !== undefined) this.node.unresizable = !merged.resizable
    this.node.unfocusable = focus !== 'normal' && !this.keyboard.holdsWindowFocus
    this.flags = merged
    this.keyboard.setMode(focus)
    this.applyNativeWindowStyle()
  }

  /**
   * Non-activating style first, all Spaces second: the add-on orders the
   * window in again when it joins all Spaces, and macOS decides then whether
   * it may float over another app's full-screen Space (a regular app's window
   * may when it is a non-activating panel).
   */
  private applyNativeWindowStyle(): void {
    this.applyNonactivating()
    this.applyAllSpaces()
    const handle = this.handle
    if (handle !== 0 && handle !== this.lastNativeHandle) {
      this.lastNativeHandle = handle
      for (const listener of [...this.nativeWindowListeners]) listener(handle)
    }
  }

  /**
   * A window that must not take the focus also must not activate the app when
   * clicked (macOS: non-activating window style through the add-on).
   */
  private applyNonactivating(): void {
    if (!nativeDesktop.hasFeature('nonactivating-window')) return
    const handle = this.handle
    if (handle) nativeDesktop.setWindowNonactivating(handle, (this.flags.focus ?? 'normal') !== 'normal')
  }

  private applyAllSpaces(): void {
    if (this.flags.allSpaces === undefined) return
    if (!nativeDesktop.hasFeature('all-spaces')) {
      if (this.flags.allSpaces && displayServerName() !== 'headless') {
        warnOnce('all-spaces', 'allSpaces is available on macOS with the vuegodot_desktop add-on only.')
      }
      return
    }
    const handle = this.handle
    if (!handle) return
    // Godot makes a new native window at every show: mark each one.
    if (!this.isMain) nativeDesktop.setWindowRecreatable(handle, this.flags.allSpaces === true)
    nativeDesktop.setWindowAllSpaces(handle, this.flags.allSpaces === true)
  }

  private applyContentScale(screenIndex: number): void {
    if ((this.options.contentScale ?? 'points') !== 'points') return
    const screen = screenByIndex(listScreens(), screenIndex)
    if (this.node.content_scale_factor !== screen.scale) this.node.content_scale_factor = screen.scale
  }

  private applyFrame(frame: DesktopWindowFrame): void {
    const screens = listScreens()
    const pixels = frameToPixels(frame, screens)
    this.node.size = new Vector2i(pixels.size.width, pixels.size.height)
    this.node.position = new Vector2i(pixels.position.x, pixels.position.y)
    this.applyContentScale(frame.screen)
  }

  private saveFrameIfMoved(): void {
    if (this.disposed || !this.options.remember || !this.visible) return
    // The next start would make a window of this size that is not maximized.
    if (this.userCanResize() && isDisplayWindowExpanded(this.id)) return
    const frame = this.getFrame()
    if (this.lastSaved && framesEqual(frame, this.lastSaved)) return
    this.lastSaved = frame
    const screen = screenByIndex(listScreens(), frame.screen)
    ;(this.options.rememberStore ?? getDefaultWindowStateStore()).save(this.options.remember, {
      ...frame,
      screenKey: screenKey(screen),
    })
  }

  getFrame(): DesktopWindowFrame {
    const position = this.node.position
    const size = this.node.size
    return pixelsToFrame(
      { x: Number(position.x), y: Number(position.y) },
      { width: Number(size.x), height: Number(size.y) },
      listScreens(),
    )
  }

  setFrame(frame: Partial<DesktopWindowFrame>): void {
    const next = { ...this.getFrame(), ...frame }
    const screens = listScreens()
    this.placeOnScreen((insets) => restoreFrame({ ...next, screenKey: '' }, screens, insets))
  }

  resize(size: Size, options: DesktopWindowResizeOptions = {}): DesktopWindowFrame {
    const anchor = anchorFraction(options.anchor ?? 'top-left')
    const keepOnScreen = options.keepOnScreen ?? true
    const handle = this.handle
    if (handle && nativeDesktop.hasFeature('anchored-resize')) {
      // One NSWindow frame change; Godot's window delegate updates the node.
      if (nativeDesktop.setWindowSizeAnchored(handle, size, anchor, keepOnScreen).ok) {
        const frame = this.getFrame()
        this.applyContentScale(frame.screen)
        return frame
      }
    }
    const next = anchoredFrame(this.getFrame(), size, anchor)
    if (keepOnScreen) {
      this.placeOnScreen((insets) => clampFrame(next, screenByIndex(listScreens(), next.screen), insets))
    } else {
      this.fitsWhenShown = false
      this.applyFrame(next)
    }
    return this.getFrame()
  }

  setFlags(flags: DesktopWindowFlags): void {
    this.applyFlags(flags)
  }

  show(options: { activate?: boolean } = {}): void {
    const wasMinimized = isDisplayWindowMinimized(this.id)
    if (this.isMain) {
      const handle = this.handle
      if (this.hiddenNatively && handle && nativeDesktop.hasFeature('real-hide')) {
        nativeDesktop.orderFrontWindow(handle, options.activate === true && this.flags.focus !== 'never')
      } else if (!this.node.visible) {
        this.node.show()
      } else if (this.hiddenNatively || wasMinimized) {
        DisplayServer.window_set_mode(DisplayServer.WindowMode.WINDOW_MODE_WINDOWED, Math.max(0, this.id))
      }
      const changed = this.hiddenNatively || wasMinimized
      this.hiddenNatively = false
      if (changed) this.afterVisibilityChange(true)
    } else if (!this.node.visible) {
      // Godot makes a new native window here (it destroyed the old one on hide).
      this.makeNativeWindow()
    } else if (wasMinimized) {
      DisplayServer.window_set_mode(DisplayServer.WindowMode.WINDOW_MODE_WINDOWED, this.id)
      this.afterVisibilityChange(true)
    }
    this.fitShownWindow()
    this.applyNativeWindowStyle()
    if (options.activate) {
      activateApp(Math.max(0, this.id))
      if (this.flags.focus === 'normal' || this.flags.focus === undefined) this.node.grab_focus()
    }
  }

  hide(): void {
    this.keyboard.end({ restoreFocus: true })
    if (!this.isMain) {
      this.node.hide()
      return
    }
    const handle = this.handle
    if (handle && nativeDesktop.hasFeature('real-hide')) {
      nativeDesktop.orderOutWindow(handle)
      if (!this.hiddenNatively) {
        this.hiddenNatively = true
        this.afterVisibilityChange(false)
      }
      return
    }
    // Godot cannot hide the main window on every platform; minimize instead.
    DisplayServer.window_set_mode(DisplayServer.WindowMode.WINDOW_MODE_MINIMIZED, Math.max(0, this.id))
    if (!this.hiddenNatively) {
      this.hiddenNatively = true
      this.afterVisibilityChange(false)
    }
  }

  startDrag(): void {
    const id = Math.max(0, this.id)
    if (DisplayServer.has_feature(WINDOW_FEATURE_DRAG)) DisplayServer.window_start_drag(id)
  }

  onVisibilityChange(handler: (visible: boolean) => void): () => void {
    this.listeners.add(handler)
    return () => this.listeners.delete(handler)
  }

  onNativeWindow(handler: (handle: number) => void): () => void {
    this.nativeWindowListeners.add(handler)
    return () => this.nativeWindowListeners.delete(handler)
  }

  private afterVisibilityChange(visible: boolean): void {
    if (visible) this.applyNativeWindowStyle()
    if (!visible) this.keyboard.end({ restoreFocus: false })
    if (this.options.pauseWhenHidden) this.setPaused(!visible)
    if (!visible) this.saveFrameIfMoved()
    for (const listener of [...this.listeners]) listener(visible)
  }

  private setPaused(paused: boolean): void {
    const targets = this.options.pauseTargets ?? (this.isMain ? [] : [this.node])
    for (const target of targets) {
      if (paused) {
        if (!this.savedProcessModes.has(target)) this.savedProcessModes.set(target, Number(target.process_mode))
        target.process_mode = PROCESS_MODE_DISABLED
      } else {
        target.process_mode = this.savedProcessModes.get(target) ?? PROCESS_MODE_INHERIT
        this.savedProcessModes.delete(target)
      }
    }
  }

  dispose(): void {
    if (this.disposed) return
    this.saveFrameIfMoved()
    this.disposed = true
    for (const cleanup of this.cleanups.splice(0)) cleanup()
    this.listeners.clear()
    this.nativeWindowListeners.clear()
    if (this.flags.allSpaces && nativeDesktop.hasFeature('all-spaces')) {
      const handle = this.handle
      if (handle) nativeDesktop.setWindowAllSpaces(handle, false)
    }
  }
}

const warnings = new Set<string>()
function warnOnce(key: string, message: string): void {
  if (warnings.has(key)) return
  warnings.add(key)
  console.warn(`[vue-godot/desktop] ${message}`)
}

let mainWindow: DesktopWindowController | null = null

/**
 * The main (root) window with the desktop API. Options apply on the first
 * call; later calls return the same object (use setFlags/setFrame to change).
 */
export function getMainDesktopWindow(options: DesktopWindowOptions = {}): DesktopWindow {
  if (mainWindow) return mainWindow
  mainWindow = new DesktopWindowController(rootWindow(), true, options)
  mainWindow.initialize()
  return mainWindow
}

/** Wrap an existing Godot Window node (for example one a Vue template created). */
export function attachDesktopWindow(node: Window, options: DesktopWindowOptions = {}): DesktopWindow {
  const root = getSceneTree()?.root
  const controller = new DesktopWindowController(node, root === node, options)
  controller.initialize()
  return controller
}

/** Create a new OS window under `parent` (default: the root window). */
export function openDesktopWindow(options: DesktopWindowOptions = {}, parent?: Node): DesktopWindow {
  warnDesktopSettings({ extraWindows: true, transparent: options.transparent })
  const node = new Window()
  node.visible = false
  ;(parent ?? rootWindow()).add_child(node)
  const controller = new DesktopWindowController(node, false, options)
  controller.initialize()
  if (options.visible !== false) controller.show()
  return controller
}

/** Forget the main window controller (tests and hot reload). */
export function resetMainDesktopWindow(): void {
  mainWindow?.dispose()
  mainWindow = null
}

export type { DesktopWindowFrame, DesktopWindowPosition, WindowAnchor }
