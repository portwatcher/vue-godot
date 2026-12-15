// Remembered window frames. The default store is a JSON file in user://.
import { DirAccess, FileAccess } from 'godot'
import type { SavedWindowFrame } from './geometry.js'

export interface WindowStateStore {
  load(key: string): SavedWindowFrame | null
  save(key: string, frame: SavedWindowFrame): void
  remove(key: string): void
}

export const DEFAULT_WINDOW_STATE_PATH = 'user://vue-godot-desktop/windows.json'

function isSavedFrame(value: unknown): value is SavedWindowFrame {
  if (typeof value !== 'object' || value === null) return false
  const record = value as Record<string, unknown>
  return (
    ['screen', 'x', 'y', 'width', 'height'].every((key) => typeof record[key] === 'number' && Number.isFinite(record[key])) &&
    typeof record['screenKey'] === 'string'
  )
}

/** Parse the store file; unknown or broken entries are dropped. */
export function parseWindowState(text: string): Record<string, SavedWindowFrame> {
  try {
    const parsed: unknown = JSON.parse(text)
    if (typeof parsed !== 'object' || parsed === null) return {}
    const entries: Record<string, SavedWindowFrame> = {}
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (isSavedFrame(value)) entries[key] = value
    }
    return entries
  } catch {
    return {}
  }
}

export function createMemoryWindowStateStore(initial: Record<string, SavedWindowFrame> = {}): WindowStateStore {
  const entries = { ...initial }
  return {
    load: (key) => entries[key] ?? null,
    save: (key, frame) => {
      entries[key] = { ...frame }
    },
    remove: (key) => {
      delete entries[key]
    },
  }
}

export function createFileWindowStateStore(path = DEFAULT_WINDOW_STATE_PATH): WindowStateStore {
  let cache: Record<string, SavedWindowFrame> | null = null
  const read = () => {
    if (cache) return cache
    cache = FileAccess.file_exists(path) ? parseWindowState(FileAccess.get_file_as_string(path)) : {}
    return cache
  }
  const write = () => {
    const directory = path.slice(0, path.lastIndexOf('/'))
    DirAccess.make_dir_recursive_absolute(directory)
    const file = FileAccess.open(path, FileAccess.ModeFlags.WRITE)
    if (!file) return
    file.store_string(JSON.stringify(cache ?? {}, null, 2))
    file.close()
  }
  return {
    load: (key) => read()[key] ?? null,
    save: (key, frame) => {
      read()[key] = { ...frame }
      write()
    },
    remove: (key) => {
      delete read()[key]
      write()
    },
  }
}

let defaultStore: WindowStateStore | null = null

export function getDefaultWindowStateStore(): WindowStateStore {
  defaultStore ??= createFileWindowStateStore()
  return defaultStore
}

/** Replace the store used by `remember` (tests, or an app's own storage). */
export function setDefaultWindowStateStore(store: WindowStateStore | null): void {
  defaultStore = store
}
