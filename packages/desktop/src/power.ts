// Frame cap and idle mode. Godot keeps rendering at the screen refresh rate
// (120 Hz on ProMotion displays) and does not pause when its windows are
// hidden; a desktop companion has to do both itself.
import { DisplayServer, Engine, OS, RenderingServer } from 'godot'
import { nativeDesktop } from './native/bridge.js'
import { scheduler } from './utils/scheduler.js'
import { connectSignal } from './utils/signals.js'
import { isHeldAwake, onWakeHoldChange } from './utils/wake.js'
import type { DesktopWindow } from './window/controller.js'
import { displayServerName } from './window/screens.js'

export interface PowerPolicyOptions {
  /** Frame cap while a window is visible. */
  activeFps: number
  /** Frame cap while idle. */
  idleFps: number
  /** When the app is idle. Default `all-hidden`. */
  idleWhen?: 'all-hidden' | 'all-hidden-or-unfocused'
  /** Windows to watch. Default: none (only `setIdle` decides). */
  windows?: readonly DesktopWindow[]
  /**
   * Stay active this long after the app would become idle, so updates that
   * wait for the next frame (a tray menu label after "Hide", a Vue update)
   * apply at the active frame rate. Leaving idle is immediate. Default 1000.
   */
  idleDelayMs?: number
  /** OS.low_processor_usage_mode while idle. Default true. */
  lowProcessorModeWhenIdle?: boolean
  /** Stop the render loop while every window is hidden. Default true. */
  stopRenderingWhenHidden?: boolean
  /**
   * macOS throttles background apps (App Nap) to about 1 fps. A visible
   * companion window must keep its frame rate, so the policy opts out of App
   * Nap while it is active and allows it again while idle. Default true.
   */
  preventAppNapWhileActive?: boolean
}

export interface PowerPolicyWindowOptions {
  /**
   * Frame cap while this window is visible (`0` = uncapped / display refresh
   * rate). When several windows are visible, the highest rate wins (`0` wins
   * over any positive cap). Default: the policy's `activeFps`.
   */
  activeFps?: number
}

export interface PowerPolicy {
  readonly idle: boolean
  addWindow(window: DesktopWindow, windowOptions?: PowerPolicyWindowOptions): () => void
  onChange(handler: (idle: boolean) => void): () => void
  /** Re-evaluate now (for example after an app-specific state change). */
  refresh(): void
  dispose(): void
}

export function createPowerPolicy(options: PowerPolicyOptions): PowerPolicy {
  const windows = new Map<DesktopWindow, PowerPolicyWindowOptions>()
  const unsubscribers = new Map<DesktopWindow, () => void>()
  const lastMinimized = new Map<DesktopWindow, boolean>()
  const listeners = new Set<(idle: boolean) => void>()
  const saved = {
    maxFps: Number(Engine.max_fps),
    lowProcessor: Boolean(OS.low_processor_usage_mode),
    renderLoop: Boolean(RenderingServer.render_loop_enabled),
  }
  let idle = false
  let appActive = true
  let disposed = false
  let cancelIdleTimer: (() => void) | null = null
  let stopMinimizeWatch: (() => void) | null = null

  const canQueryMinimize = (): boolean => {
    const server = displayServerName()
    return server !== '' && server !== 'headless' && server !== 'Wayland'
  }

  const hasNativeMinimizeEvents = (): boolean =>
    nativeDesktop.hasFeature('window-minimize-events') && nativeDesktop.hasSignal('window_minimized_changed')

  const isWindowMinimized = (window: DesktopWindow): boolean => {
    if (!canQueryMinimize()) return false
    try {
      const id = window.id
      const minimized = DisplayServer.WindowMode?.WINDOW_MODE_MINIMIZED
      if (id >= 0 && typeof minimized === 'number' && DisplayServer.window_get_mode(id) === minimized) {
        return true
      }
    } catch {
      // Ignore missing DisplayServer methods in mock/headless environments.
    }
    return false
  }

  const isWindowVisible = (window: DesktopWindow): boolean =>
    window.visible && !isWindowMinimized(window)

  const syncMinimizeWatch = () => {
    let anyOpen = false
    for (const window of windows.keys()) {
      if (window.visible) {
        anyOpen = true
        break
      }
    }
    // On macOS with the native add-on, NSWindowDidMiniaturize/DidDeminiaturize
    // notifications drive evaluate() directly; polling runs only as a fallback.
    if (!anyOpen || disposed || !canQueryMinimize() || hasNativeMinimizeEvents()) {
      stopMinimizeWatch?.()
      stopMinimizeWatch = null
      return
    }
    if (!stopMinimizeWatch) {
      stopMinimizeWatch = scheduler().every(500, () => {
        if (disposed) return
        for (const window of windows.keys()) {
          if (isWindowMinimized(window) !== (lastMinimized.get(window) ?? false)) {
            evaluate()
            return
          }
        }
      })
    }
  }

  const appFocused = () => {
    if (nativeDesktop.hasFeature('activate-app')) return appActive
    try {
      return DisplayServer.window_is_focused(0)
    } catch {
      return true
    }
  }

  const resolvedActiveFps = () => {
    let best: number | null = null
    for (const [window, winOptions] of windows) {
      if (!isWindowVisible(window)) {
        continue
      }
      const wanted = winOptions.activeFps ?? options.activeFps
      if (wanted === 0) {
        return 0
      }
      if (best === null || wanted > best) {
        best = wanted
      }
    }
    return best ?? options.activeFps
  }

  const apply = (nextIdle: boolean, allHidden: boolean) => {
    if (options.preventAppNapWhileActive !== false && nativeDesktop.hasFeature('app-nap')) {
      nativeDesktop.setAppNapSuppressed(!nextIdle)
    }
    Engine.max_fps = nextIdle ? options.idleFps : resolvedActiveFps()
    OS.low_processor_usage_mode = nextIdle && options.lowProcessorModeWhenIdle !== false ? true : saved.lowProcessor
    RenderingServer.render_loop_enabled = !(allHidden && options.stopRenderingWhenHidden !== false)
  }

  const setIdle = (nextIdle: boolean, allHidden: boolean) => {
    apply(nextIdle, allHidden)
    if (nextIdle !== idle) {
      idle = nextIdle
      for (const listener of [...listeners]) listener(idle)
    }
  }

  const allWindowsHidden = () => {
    if (windows.size === 0) {
      return false
    }
    for (const window of windows.keys()) {
      if (isWindowVisible(window)) {
        return false
      }
    }
    return true
  }

  const evaluate = () => {
    if (disposed) return
    for (const window of windows.keys()) {
      lastMinimized.set(window, isWindowMinimized(window))
    }
    syncMinimizeWatch()
    const allHidden = allWindowsHidden()
    const unfocused = options.idleWhen === 'all-hidden-or-unfocused' && !appFocused()
    // A hold (tray menu about to change, say) keeps the app active.
    const wantIdle = (allHidden || unfocused) && !isHeldAwake()
    if (!wantIdle) {
      cancelIdleTimer?.()
      cancelIdleTimer = null
      setIdle(false, allHidden)
      return
    }
    const delay = options.idleDelayMs ?? 1000
    if (idle || delay <= 0) {
      setIdle(true, allHidden)
      return
    }
    // Active a little longer; the render loop follows the windows at once.
    apply(false, allHidden)
    cancelIdleTimer ??= scheduler().after(delay, () => {
      cancelIdleTimer = null
      if (disposed) return
      const hidden = allWindowsHidden()
      const unfocusedNow = options.idleWhen === 'all-hidden-or-unfocused' && !appFocused()
      if ((hidden || unfocusedNow) && !isHeldAwake()) setIdle(true, hidden)
      else evaluate()
    })
  }

  const stopWakeHolds = onWakeHoldChange(() => evaluate())

  const stopActivation = nativeDesktop.connect('app_activation_changed', (active) => {
    appActive = active === true
    evaluate()
  })

  const stopMinimizeEvents = nativeDesktop.hasSignal('window_minimized_changed')
    ? nativeDesktop.connect('window_minimized_changed', () => evaluate())
    : () => undefined

  const policy: PowerPolicy = {
    get idle() {
      return idle
    },
    addWindow(window, windowOptions = {}) {
      windows.set(window, { ...windowOptions })
      if (!unsubscribers.has(window)) {
        const cleanups: Array<() => void> = [window.onVisibilityChange(() => evaluate())]
        const node = window.node
        if (node.focus_entered) cleanups.push(connectSignal(node.focus_entered, () => evaluate()))
        if (node.focus_exited) cleanups.push(connectSignal(node.focus_exited, () => evaluate()))
        if (node.size_changed) cleanups.push(connectSignal(node.size_changed, () => evaluate()))
        unsubscribers.set(window, () => {
          for (const stop of cleanups.splice(0)) stop()
        })
      }
      evaluate()
      return () => {
        windows.delete(window)
        lastMinimized.delete(window)
        unsubscribers.get(window)?.()
        unsubscribers.delete(window)
        evaluate()
      }
    },
    onChange(handler) {
      listeners.add(handler)
      return () => listeners.delete(handler)
    },
    refresh: evaluate,
    dispose() {
      if (disposed) return
      disposed = true
      stopActivation()
      stopMinimizeEvents()
      stopWakeHolds()
      stopMinimizeWatch?.()
      stopMinimizeWatch = null
      cancelIdleTimer?.()
      cancelIdleTimer = null
      for (const unsubscribe of unsubscribers.values()) unsubscribe()
      unsubscribers.clear()
      lastMinimized.clear()
      windows.clear()
      listeners.clear()
      if (nativeDesktop.hasFeature('app-nap')) nativeDesktop.setAppNapSuppressed(false)
      Engine.max_fps = saved.maxFps
      OS.low_processor_usage_mode = saved.lowProcessor
      RenderingServer.render_loop_enabled = saved.renderLoop
    },
  }
  for (const window of options.windows ?? []) policy.addWindow(window)
  evaluate()
  return policy
}
