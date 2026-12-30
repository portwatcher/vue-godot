// Files between the app and the device: pick, save, read.
import { DirAccess, FileAccess, OS, ProjectSettings } from 'godot'
import { isFilesAdapter } from './adapterGuards.js'
import type { FilesAdapter, PickedFile, PickFilesOptions } from './adapters.js'
import { registeredAdapter, requireAdapter } from './utils/adapterAccess.js'

export { FileExchangeError, isFileExchangeError } from './fileErrors.js'
export type { FileExchangeFailureReason } from './fileErrors.js'
export type { PickedFile, PickFilesOptions } from './adapters.js'

export type SaveFileOptions = {
  /** The name the user sees. */
  name: string
  /** MIME type; by default it comes from the name. */
  type?: string
  /** true: the user chooses the place. Default false: the downloads folder. */
  ask?: boolean
} & ({ data: Uint8Array } | { path: string })

export interface SaveFileResult {
  /** False when the user closed the dialog. */
  saved: boolean
  /** Where it is, for a message to the user, e.g. "Download/card.png". */
  location?: string
}

export function getRegisteredFilesAdapter(): FilesAdapter | null {
  return registeredAdapter('files', isFilesAdapter)
}

/**
 * Let the user choose files. Returns [] when the user closes the picker.
 * On Android `path` is a copy in the app's cache, which is gone after the next
 * start of the app. On a desktop it is the file of the user itself. So copy a
 * file that the app wants to keep, and never move or change it.
 */
export async function pickFiles(
  options: PickFilesOptions = {},
): Promise<PickedFile[]> {
  const adapter = await requireAdapter('files', isFilesAdapter)
  return adapter.pickFiles(options)
}

/** Give a file to the user: into the downloads folder, or where they choose. */
export async function saveFile(
  options: SaveFileOptions,
): Promise<SaveFileResult> {
  const adapter = await requireAdapter('files', isFilesAdapter)
  const { name, type = '', ask = false } = options
  if ('path' in options) {
    return adapter.saveFile({ name, type, ask, path: toSystemPath(options.path) })
  }
  const path = writeTemporaryFile(options.data)
  try {
    return await adapter.saveFile({ name, type, ask, path })
  } finally {
    removeFile(path)
  }
}

/** The content of a picked file, or of any file that Godot can open. */
export function readFileBytes(path: string): Uint8Array {
  const file = FileAccess.open(path, FileAccess.ModeFlags.READ)
  if (!file) throw new Error(`The file cannot be read: ${path}`)
  try {
    return new Uint8Array(file.get_buffer(file.get_length()).to_array_buffer())
  } finally {
    file.close()
  }
}

/** `user://…` as the path that native code can open. */
export function toSystemPath(path: string): string {
  return /^(user|res):\/\//.test(path)
    ? String(ProjectSettings.globalize_path(path))
    : path
}

let temporaryFiles = 0

function writeTemporaryFile(data: Uint8Array): string {
  const path = `${String(OS.get_cache_dir())}/vuegodot-save-${Date.now()}-${temporaryFiles++}`
  const file = FileAccess.open(path, FileAccess.ModeFlags.WRITE)
  if (!file) throw new Error('No temporary file can be written.')
  const written = file.store_buffer(data)
  file.close()
  if (!written) {
    removeFile(path)
    throw new Error('The temporary file cannot be written: the storage may be full.')
  }
  return path
}

function removeFile(path: string): void {
  DirAccess.remove_absolute(path)
}
