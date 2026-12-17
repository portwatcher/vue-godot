// The device package's SecureStorageAdapter on a file in the app's user data
// directory, for apps that choose a file over the macOS Keychain (no system
// prompt can ever come: this module never calls the Keychain, and it does not
// read old Keychain items either).
//
// What protects the data: on macOS and Linux the directory has mode 0700 and
// the file 0600, set when they are made and checked at every read and write
// (a wider mode is narrowed again, or the request is refused). Other users of
// the machine cannot read it; every program that runs as the same user can.
// The file is not encrypted. On Windows the user profile's access list is
// the protection (Godot reports no Unix modes there).
//
// A write goes to a temporary file in the same directory (mode 0600 before
// any data is written) that then replaces the file by a rename, so a crash
// leaves the old or the new file, never half of one. A damaged file reads as
// empty ("not found"), and the next write replaces it. Errors name the
// operation and the path, never a value.
import type { DeviceCapabilityStatus, SecureStorageAdapter } from '@vue-godot/device'
import { DirAccess, FileAccess, OS } from 'godot'
import { currentDesktopPlatform } from './os.js'
import { DESKTOP_PLUGIN_NAME, SecureStorageError } from './secure-storage.js'
import type { SecureStorageOperation } from './secure-storage.js'

/** The file operations the adapter needs (Godot's by default; tests give their own). */
export interface SecureFileSystem {
  /** The file's text, or null when it does not exist or cannot be read. */
  readText(path: string): string | null
  /** Write (create or truncate) a file; `mode` is set before any data is written. */
  writeText(path: string, text: string, mode: number): boolean
  /** Unix mode bits (0o777) of a file or directory; null where there are none (Windows) or it does not exist. */
  mode(path: string): number | null
  setMode(path: string, mode: number): boolean
  exists(path: string): boolean
  directoryExists(path: string): boolean
  makeDirectory(path: string): boolean
  /** Move `from` over `to` (replacing it). */
  rename(from: string, to: string): boolean
  remove(path: string): boolean
}

export const SECURE_DIRECTORY_MODE = 0o700
export const SECURE_FILE_MODE = 0o600

// Godot's Error.OK (not imported: the enum object is not exported by every runtime).
const OK = 0

/** Godot's FileAccess and DirAccess. */
export function createGodotSecureFileSystem(): SecureFileSystem {
  const unixModes = currentDesktopPlatform() !== 'windows'
  return {
    readText(path) {
      if (!FileAccess.file_exists(path)) return null
      const file = FileAccess.open(path, FileAccess.ModeFlags.READ)
      if (!file) return null
      const text = file.get_as_text()
      file.close()
      return text
    },
    writeText(path, text, mode) {
      const file = FileAccess.open(path, FileAccess.ModeFlags.WRITE)
      if (!file) return false
      // The file exists now and is still empty: narrow it before the data.
      if (unixModes && FileAccess.set_unix_permissions(path, mode as FileAccess.UnixPermissionFlags) !== OK) {
        file.close()
        DirAccess.remove_absolute(path)
        return false
      }
      file.store_string(text)
      const failed = file.get_error() !== OK
      file.close()
      return !failed
    },
    mode(path) {
      if (!unixModes || (!FileAccess.file_exists(path) && !DirAccess.dir_exists_absolute(path))) return null
      return Number(FileAccess.get_unix_permissions(path)) & 0o777
    },
    setMode(path, mode) {
      return !unixModes || FileAccess.set_unix_permissions(path, mode as FileAccess.UnixPermissionFlags) === OK
    },
    exists: (path) => FileAccess.file_exists(path),
    directoryExists: (path) => DirAccess.dir_exists_absolute(path),
    makeDirectory: (path) => DirAccess.make_dir_recursive_absolute(path) === OK,
    rename: (from, to) => DirAccess.rename_absolute(from, to) === OK,
    remove: (path) => DirAccess.remove_absolute(path) === OK,
  }
}

/** What to do when the directory or the file is readable or writable by others. */
export type WidePermissionPolicy = 'repair' | 'refuse'

export interface FileSecureStorageOptions {
  /** The directory of the files. Default: `<user data dir>/vue-godot-secure-storage`. */
  directory?: string
  /** `repair` (default): narrow the mode again and go on; `refuse`: fail with `insecure-permissions`. */
  widePermissions?: WidePermissionPolicy
  /** The file operations (default: Godot's). */
  fileSystem?: SecureFileSystem
}

export const DEFAULT_SECURE_STORAGE_DIRECTORY_NAME = 'vue-godot-secure-storage'

/** A file name from a service name: letters, digits, '.', '_' and '-' only. */
export function secureStorageFileName(service: string): string {
  const name = service.replace(/[^A-Za-z0-9._-]/g, '_').replace(/^\.+/, '_')
  return `${name || 'secure-storage'}.json`
}

function defaultDirectory(): string {
  return `${OS.get_user_data_dir()}/${DEFAULT_SECURE_STORAGE_DIRECTORY_NAME}`
}

/** The stored items, or {} for a missing or damaged file. */
export function parseSecureStorageFile(text: string | null): Record<string, string> {
  if (text === null) return {}
  try {
    const parsed: unknown = JSON.parse(text)
    const items = typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, unknown>)['items'] : null
    if (typeof items !== 'object' || items === null) return {}
    const result: Record<string, string> = {}
    for (const [key, value] of Object.entries(items as Record<string, unknown>)) {
      if (typeof value === 'string') result[key] = value
    }
    return result
  } catch {
    return {}
  }
}

export function createFileSecureStorageAdapter(service: string, options: FileSecureStorageOptions = {}): SecureStorageAdapter {
  const fileSystem = options.fileSystem ?? createGodotSecureFileSystem()
  const policy: WidePermissionPolicy = options.widePermissions ?? 'repair'
  const directory = (options.directory ?? defaultDirectory()).replace(/\/+$/, '')
  const path = `${directory}/${secureStorageFileName(service)}`
  const temporary = `${path}.tmp`

  const fail = (operation: SecureStorageOperation, reason: 'insecure-permissions' | 'failed', what: string): never => {
    throw new SecureStorageError(reason, operation, 0, `Secure storage file ${operation} failed (${reason}): ${what}`)
  }

  // The mode of an existing directory or file: no group or other bits.
  const keepPrivate = (operation: SecureStorageOperation, target: string, expected: number) => {
    const mode = fileSystem.mode(target)
    if (mode === null || (mode & 0o077) === 0) return
    if (policy === 'refuse') {
      fail(operation, 'insecure-permissions', `${target} has mode ${mode.toString(8)}, wider than ${expected.toString(8)}`)
    }
    const repaired = fileSystem.setMode(target, expected) ? fileSystem.mode(target) : mode
    if (repaired !== null && (repaired & 0o077) !== 0) {
      fail(operation, 'insecure-permissions', `${target} has mode ${repaired.toString(8)} and could not be narrowed`)
    }
  }

  const read = (operation: SecureStorageOperation): Record<string, string> => {
    if (!fileSystem.directoryExists(directory)) return {}
    keepPrivate(operation, directory, SECURE_DIRECTORY_MODE)
    if (!fileSystem.exists(path)) return {}
    keepPrivate(operation, path, SECURE_FILE_MODE)
    return parseSecureStorageFile(fileSystem.readText(path))
  }

  const write = (operation: SecureStorageOperation, items: Record<string, string>) => {
    if (!fileSystem.directoryExists(directory)) {
      if (!fileSystem.makeDirectory(directory) || !fileSystem.setMode(directory, SECURE_DIRECTORY_MODE)) {
        fail(operation, 'failed', `could not make ${directory}`)
      }
    }
    keepPrivate(operation, directory, SECURE_DIRECTORY_MODE)
    if (Object.keys(items).length === 0) {
      if (fileSystem.exists(path) && !fileSystem.remove(path)) fail(operation, 'failed', `could not remove ${path}`)
      return
    }
    const text = JSON.stringify({ version: 1, items })
    if (!fileSystem.writeText(temporary, text, SECURE_FILE_MODE)) {
      fileSystem.remove(temporary)
      fail(operation, 'failed', `could not write ${temporary}`)
    }
    if (!fileSystem.rename(temporary, path)) {
      fileSystem.remove(temporary)
      fail(operation, 'failed', `could not replace ${path}`)
    }
  }

  return {
    capability: 'secure-storage',
    pluginName: `${DESKTOP_PLUGIN_NAME}.file`,
    getStatus(): DeviceCapabilityStatus<'secure-storage'> {
      return { capability: 'secure-storage', state: 'supported', pluginName: `${DESKTOP_PLUGIN_NAME}.file` }
    },
    async getItem(key) {
      return read('read')[key] ?? null
    },
    async setItem(key, value) {
      const items = read('write')
      items[key] = value
      write('write', items)
    },
    async removeItem(key) {
      const items = read('delete')
      if (!(key in items)) return
      delete items[key]
      write('delete', items)
    },
  }
}
