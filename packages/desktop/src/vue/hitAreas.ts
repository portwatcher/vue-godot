// Registry that joins `v-hit-area` Controls to the hit region of the window
// that holds them. Children mount before their DesktopWindow, so shapes are
// kept per window node and picked up when the region exists.
import type { Control, Window } from 'godot'
import type { HitShape } from '../hit-region/shapes.js'

type Listener = () => void

const shapesByWindow = new Map<number, Map<object, HitShape>>()
const listenersByWindow = new Map<number, Set<Listener>>()

function windowKey(window: Window): number {
  return Number(window.get_instance_id())
}

function notify(key: number): void {
  for (const listener of [...(listenersByWindow.get(key) ?? [])]) listener()
}

export function addHitArea(control: Control, paddingPt?: number): () => void {
  const window = control.get_window()
  if (!window) return () => undefined
  const key = windowKey(window)
  const owner = {}
  const shapes = shapesByWindow.get(key) ?? new Map<object, HitShape>()
  shapesByWindow.set(key, shapes)
  shapes.set(owner, paddingPt === undefined ? { kind: 'control', control } : { kind: 'control', control, paddingPt })
  notify(key)
  return () => {
    shapes.delete(owner)
    if (shapes.size === 0) shapesByWindow.delete(key)
    notify(key)
  }
}

export function hitAreasOf(window: Window): HitShape[] {
  return [...(shapesByWindow.get(windowKey(window))?.values() ?? [])]
}

export function onHitAreasChange(window: Window, listener: Listener): () => void {
  const key = windowKey(window)
  const listeners = listenersByWindow.get(key) ?? new Set<Listener>()
  listenersByWindow.set(key, listeners)
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0) listenersByWindow.delete(key)
  }
}
