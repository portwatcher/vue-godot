import { GodotFile } from '@vue-godot/browser'
import { FileAccess } from 'godot'
import type { Platform } from '../platform.js'

/** `pickFiles()` of `@vue-godot/device/files`, or a function of the app that does the same. */
export type PickFiles = (options: { accept: string; multiple: boolean; maxBytes?: number }) => Promise<readonly PickedFile[]>
interface PickedFile {
  name: string
  type: string
  /** Milliseconds since 1970. */
  lastModified: number
  path: string
}

export interface FilePickerOptions {
  /** Refuse larger files. The content of a picked file is in the memory, so set it where a user could pick a film. */
  maxBytes?: number
}

/** `platform.pickFiles` for `<input type="file">`: asks for the files that the field accepts, and reads them. */
export function createFilePicker(pickFiles: PickFiles, { maxBytes }: FilePickerOptions = {}): NonNullable<Platform['pickFiles']> {
  return async ({ accept, multiple }) => {
    const picked = await pickFiles({ accept, multiple, ...(maxBytes ? { maxBytes } : {}) })
    return picked.map(({ name, type, lastModified, path }) => new GodotFile([read(path)], name, { type, lastModified }))
  }
}

function read(path: string): ArrayBuffer {
  const file = FileAccess.open(path, FileAccess.ModeFlags.READ)
  if (!file) throw new Error(`The file cannot be read: ${path}`)
  try {
    return file.get_buffer(file.get_length()).to_array_buffer()
  } finally {
    file.close()
  }
}
