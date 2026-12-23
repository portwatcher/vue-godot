// Repeating and one-shot callbacks on the SceneTree, independent of the
// browser polyfills (which an app may not install). Without a SceneTree (a
// custom MainLoop, or before the tree runs) `after` falls back to
// setTimeout where the runtime has it; canSchedule() says whether a
// callback can run at all.
import { Engine, SceneTree } from 'godot'
import type { Window } from 'godot'
import { connectSignal } from './signals.js'

function sceneTree(): SceneTree | null {
  const loop: unknown = Engine.get_main_loop()
  return loop instanceof SceneTree ? loop : null
}

export interface Scheduler {
  every(intervalMs: number, callback: () => void): () => void
  after(delayMs: number, callback: () => void): () => void
  nextFrame(callback: () => void): () => void
  /** False when `after` cannot run a callback (no SceneTree and no setTimeout). */
  canSchedule(): boolean
}

type TimerGlobals = {
  setTimeout?: (callback: () => void, ms: number) => unknown
  clearTimeout?: (handle: unknown) => void
}

function timerGlobals(): TimerGlobals {
  return globalThis as unknown as TimerGlobals
}

function createSceneTreeScheduler(): Scheduler {
  return {
    every(intervalMs, callback) {
      let cancelled = false
      let disconnect: () => void = () => undefined
      const arm = () => {
        const tree = sceneTree()
        if (!tree || cancelled) return
        const timer = tree.create_timer(Math.max(0.001, intervalMs / 1000), true)
        disconnect = connectSignal(timer.timeout, () => {
          disconnect()
          if (cancelled) return
          try {
            callback()
          } finally {
            arm()
          }
        })
      }
      arm()
      return () => {
        cancelled = true
        disconnect()
      }
    },
    after(delayMs, callback) {
      const tree = sceneTree()
      if (!tree) {
        const { setTimeout: start, clearTimeout: clear } = timerGlobals()
        if (typeof start !== 'function') return () => undefined
        const handle = start(callback, Math.max(1, delayMs))
        return () => clear?.(handle)
      }
      let cancelled = false
      const timer = tree.create_timer(Math.max(0.001, delayMs / 1000), true)
      const disconnect = connectSignal(timer.timeout, () => {
        disconnect()
        if (!cancelled) callback()
      })
      return () => {
        cancelled = true
        disconnect()
      }
    },
    canSchedule() {
      return sceneTree() !== null || typeof timerGlobals().setTimeout === 'function'
    },
    nextFrame(callback) {
      const tree = sceneTree()
      if (!tree) return () => undefined
      let cancelled = false
      const disconnect = connectSignal(tree.process_frame, () => {
        disconnect()
        if (!cancelled) callback()
      })
      return () => {
        cancelled = true
        disconnect()
      }
    },
  }
}

let current: Scheduler | null = null

export function scheduler(): Scheduler {
  current ??= createSceneTreeScheduler()
  return current
}

/** Replace the scheduler (unit tests drive time by hand). */
export function setScheduler(next: Scheduler | null): void {
  current = next
}

export function getSceneTree(): SceneTree | null {
  return sceneTree()
}

export function getRootWindow(): Window | null {
  // The root of a SceneTree is always a Window; the typings say Node.
  return (sceneTree()?.root as Window | undefined) ?? null
}
