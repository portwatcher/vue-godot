export type GodotPropertyTarget = {
  has_method(method: string): boolean
  set?: (key: string, value: unknown) => void
  get?: (key: string) => unknown
  set_indexed?: (path: string, value: unknown) => void
  get_indexed?: (path: string) => unknown
  /** Only a CanvasItem has it. */
  queue_redraw?: () => void
}

type GodotPropertyGetter = GodotPropertyTarget & {
  get: (key: string) => unknown
}

type GodotPropertySetter = GodotPropertyTarget & {
  set: (key: string, value: unknown) => void
}

/**
 * Godot changes the picture of a CanvasItem for these without a redraw, so
 * nobody hears of it. A screen in the 3D world draws only after a change, and
 * the `draw` signal is how it knows.
 */
const SILENT_PROPERTIES = new Set([
  'modulate',
  'self_modulate',
  'show_behind_parent',
  'z_index',
  'z_as_relative',
  'y_sort_enabled',
  'material',
  'use_parent_material',
  'texture_filter',
  'texture_repeat',
])

const initialPropValues = new WeakMap<object, Map<string, unknown>>()

function getCachedDefaults(target: object) {
  let defaults = initialPropValues.get(target)
  if (!defaults) {
    defaults = new Map<string, unknown>()
    initialPropValues.set(target, defaults)
  }
  return defaults
}

function hasGodotGetter(el: GodotPropertyTarget): el is GodotPropertyGetter {
  return el.has_method('get') && typeof el.get === 'function'
}

function hasGodotSetter(el: GodotPropertyTarget): el is GodotPropertySetter {
  return el.has_method('set') && typeof el.set === 'function'
}

/**
 * `custom_minimum_size:y` names a part of a property. `Object.set()` ignores
 * such a path without an error; only the indexed methods accept it.
 */
function isSubPath(key: string): boolean {
  return key.includes(':')
}

function readProperty(el: GodotPropertyGetter, key: string): unknown {
  return isSubPath(key) && el.get_indexed
    ? el.get_indexed(key)
    : el.get(key)
}

function writeProperty(
  el: GodotPropertySetter,
  key: string,
  value: unknown,
): void {
  if (isSubPath(key) && el.set_indexed) {
    el.set_indexed(key, value)
  } else {
    el.set(key, value)
  }
}

function formatError(error: unknown): string {
  if (error instanceof Error && error.message) {
    return error.message
  }
  return String(error)
}

function tryReadGodotProperty(
  el: GodotPropertyGetter,
  key: string,
  warn: (message: string) => void,
): { ok: true; value: unknown } | { ok: false } {
  try {
    return { ok: true, value: readProperty(el, key) }
  } catch (error) {
    warn(
      `[vue-godot] Unable to read current value for prop "${key}" before update; reset on removal will be unavailable: ${formatError(error)}`,
    )
    return { ok: false }
  }
}

function trySetGodotProperty(
  el: GodotPropertySetter,
  key: string,
  value: unknown,
  warn: (message: string) => void,
): boolean {
  try {
    writeProperty(el, key, value)
    if (SILENT_PROPERTIES.has(key.split(':', 1)[0])) el.queue_redraw?.()
    return true
  } catch (error) {
    warn(
      `[vue-godot] Unable to set prop "${key}"; the Godot property may be unsupported for this node or the value may be invalid: ${formatError(error)}`,
    )
    return false
  }
}

export function patchGodotProperty(
  el: GodotPropertyTarget,
  key: string,
  next: unknown,
  warn: (message: string) => void = console.warn,
) {
  if (!hasGodotSetter(el)) {
    warn(`object has no method "set"`)
    Reflect.set(el, key, next)
    return
  }

  const defaults = getCachedDefaults(el as object)

  if (next != null) {
    if (!defaults.has(key) && hasGodotGetter(el)) {
      const currentValue = tryReadGodotProperty(el, key, warn)
      if (currentValue.ok) {
        defaults.set(key, currentValue.value)
      }
    }
    trySetGodotProperty(el, key, next, warn)
    return
  }

  if (defaults.has(key)) {
    trySetGodotProperty(el, key, defaults.get(key), warn)
    return
  }

  warn(
    `[vue-godot] Unable to reset prop "${key}" generically; no cached default value is available`,
  )
}
