// Frame cap and idle mode. Godot keeps rendering at the screen refresh rate
// (120 Hz on ProMotion displays) and does not pause when its windows are
// hidden; a desktop companion has to do both itself.
import { DisplayServer, Engine, OS, RenderingServer } from 'godot'
import { nativeDesktop } from './native/bridge.js'
import type { DesktopWindow } from './window/controller.js'

export interface PowerPolicyOptions {
  /** Frame cap while a window is visible. */
  activeFps: number
  /** Frame cap while idle. */
  idleFps: number
  /** When the app is idle. Default `all-hidden`. */
  idleWhen?: 'all-hidden' | 'all-hidden-or-unfocused'
  /** Windows to watch. Default: none (only `setIdle` decides). */
  windows?: readonly DesktopWindow[]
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

export interface PowerPolicy {
  readonly idle: boolean
  addWindow(window: DesktopWindow): () => void
  onChange(handler: (idle: boolean) => void): () => void
  /** Re-evaluate now (for example after an app-specific state change). */
  refresh(): void
  dispose(): void
}

export function createPowerPolicy(options: PowerPolicyOptions): PowerPolicy {
  const windows = new Set<DesktopWindow>()
  const unsubscribers = new Map<DesktopWindow, () => void>()
  const listeners = new Set<(idle: boolean) => void>()
  const saved = {
    maxFps: Number(Engine.max_fps),
    lowProcessor: Boolean(OS.low_processor_usage_mode),
    renderLoop: Boolean(RenderingServer.render_loop_enabled),
  }
  let idle = false
  let appActive = true
  let disposed = false

  const appFocused = () => {
    if (nativeDesktop.hasFeature('activate-app')) return appActive
    try {
      return DisplayServer.window_is_focused(0)
    } catch {
      return true
    }
  }

  const apply = (nextIdle: boolean, allHidden: boolean) => {
    if (options.preventAppNapWhileActive !== false && nativeDesktop.hasFeature('app-nap')) {
      nativeDesktop.setAppNapSuppressed(!nextIdle)
    }
    Engine.max_fps = nextIdle ? options.idleFps : options.activeFps
    OS.low_processor_usage_mode = nextIdle && options.lowProcessorModeWhenIdle !== false ? true : saved.lowProcessor
    RenderingServer.render_loop_enabled = !(allHidden && options.stopRenderingWhenHidden !== false)
  }

  const evaluate = () => {
    if (disposed) return
    const allHidden = windows.size > 0 && [...windows].every((window) => !window.visible)
    const unfocused = options.idleWhen === 'all-hidden-or-unfocused' && !appFocused()
    const nextIdle = allHidden || unfocused
    apply(nextIdle, allHidden)
    if (nextIdle !== idle) {
      idle = nextIdle
      for (const listener of [...listeners]) listener(idle)
    }
  }

  const stopActivation = nativeDesktop.connect('app_activation_changed', (active) => {
    appActive = active === true
    evaluate()
  })

  const policy: PowerPolicy = {
    get idle() {
      return idle
    },
    addWindow(window) {
      windows.add(window)
      unsubscribers.set(window, window.onVisibilityChange(() => evaluate()))
      evaluate()
      return () => {
        windows.delete(window)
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
      for (const unsubscribe of unsubscribers.values()) unsubscribe()
      unsubscribers.clear()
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
