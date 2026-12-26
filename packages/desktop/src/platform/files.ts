// The device package's FilesAdapter with the file dialogs of the system, which
// Godot opens on macOS, Windows and Linux. It needs no add-on.
import { FileExchangeError } from '@vue-godot/device'
import type { FilesAdapter, PickedFile } from '@vue-godot/device'
import { createSerialQueue } from '@vue-godot/device/native'
import { Callable, DirAccess, DisplayServer, FileAccess, OS } from 'godot'
import { nativeDesktop } from '../native/bridge.js'
import { toList } from '../utils/collections.js'
import { scheduler } from '../utils/scheduler.js'
import { parseAccept, typeOfFileName } from './file-types.js'
import { currentDesktopPlatform } from './os.js'
import { DESKTOP_PLUGIN_NAME } from './secure-storage.js'

export interface DesktopFilesOptions {
  /** Title of the dialog that opens files. macOS shows none. Default `Open`. */
  openTitle?: string
  /** Title of the dialog that asks where to save. macOS shows none. Default `Save as`. */
  saveTitle?: string
}

/** An ending that no file has. */
const NO_ENDING = 'vuegodot-none'

/**
 * Godot takes one text for each choice of the dialog: `*.png,*.jpg`.
 *
 * On macOS it renames a picked file in its answer when the first type of the
 * filter has another usual ending than the filter: with `*.jpg`, `a.jpeg` comes
 * back as `a.jpg`, which does not exist. A first type of our own prevents that.
 */
export function dialogFilters(endings: readonly string[] | null): string[] {
  if (!endings) return []
  const all = currentDesktopPlatform() === 'macos' ? [NO_ENDING, ...endings] : endings
  return [all.map((ending) => `*.${ending}`).join(',')]
}

/** A name from the app as a plain file name on every system: no folders, no letters that Windows refuses. */
export function safeFileName(name: string): string {
  const plain = name.replace(/^[^]*[\\/]/, '').replace(/[\u0000-\u001f:*?"<>|]/g, '')
  return plain.replace(/^[. ]+|[. ]+$/g, '') || 'file'
}

/** `card.png`, then `card (1).png`: a file of the user is never replaced without a question. */
function freePath(directory: string, name: string): string {
  const [, base = name, ending = ''] = /^(.+?)(\.[^.]+)?$/.exec(name) ?? []
  for (let count = 0; ; count++) {
    const path = `${directory}/${base}${count > 0 ? ` (${count})` : ''}${ending}`
    if (!FileAccess.file_exists(path) && !DirAccess.dir_exists_absolute(path)) return path
  }
}

function folderOf(path: string): string {
  return path.slice(0, Math.max(path.lastIndexOf('/'), 1))
}

/** macOS and Windows find a file under a name in other letters too. */
function isSameFile(a: string, b: string): boolean {
  const plain = (path: string): string => {
    const slashes = path.replace(/\\/g, '/')
    return currentDesktopPlatform() === 'linux' ? slashes : slashes.toLowerCase()
  }
  return plain(a) === plain(b)
}

function copyFile(from: string, to: string): void {
  // A copy of a file onto itself would leave it empty.
  if (isSameFile(from, to)) return
  const error = DirAccess.copy_absolute(from, to)
  if (error) throw new FileExchangeError('failed', `The file cannot be written: ${to} (${String(error)}).`)
}

const windowIds = (): number[] => toList<number>(DisplayServer.get_window_list())

/** The window that the user works in. Not a popup: it closes when the dialog takes the focus, and Godot gives it no dialog. */
function focusedWindow(): number | undefined {
  const { WINDOW_FLAG_POPUP: popup } = DisplayServer.WindowFlags
  return windowIds().find((id) => DisplayServer.window_is_focused(id) && !DisplayServer.window_get_flag(popup, id))
}

/**
 * Calls `closed` when the window goes away. On macOS the dialog hangs on its window, and Godot closes the window without
 * ending the dialog, so no answer ever comes. The main window only hides, and the add-on cancels its dialog (`order_out` in
 * godot_appkit.mm). On Windows and Linux the dialog stays open without the window, and answers.
 */
function watchOwner(window: number | undefined, closed: () => void): () => void {
  if (window === undefined || currentDesktopPlatform() !== 'macos') return () => {}
  return scheduler().every(250, () => {
    if (!windowIds().includes(window)) closed()
  })
}

/** Picks and saves files with the dialogs of the system, one at a time. */
export function createDesktopFilesAdapter({ openTitle = 'Open', saveTitle = 'Save as' }: DesktopFilesOptions = {}): FilesAdapter {
  const oneByOne = createSerialQueue()
  /** The next dialog starts where the last one ended. */
  let folder = ''

  /** Null when the user closed the dialog, or its window went away. */
  const ask = async (title: string, mode: DisplayServer.FileDialogMode, directory: string, name: string, filters: string[]): Promise<string[] | null> => {
    // The dialog belongs to the window that the user works in. On another one it could wait below a window that is hidden, and Godot
    // brings the window to the front afterwards. A click on a window that takes no focus leaves none: the dialog stands alone then.
    const window = focusedWindow()
    const activated = window === undefined && nativeDesktop.hasFeature('activate-app') && !nativeDesktop.activateApp().wasActive
    let unwatch = (): void => {}
    try {
      const paths = await new Promise<string[] | null>((resolve, reject) => {
        const answer = new Callable((ok, chosen) => resolve(ok === true ? toList<string>(chosen).map(String) : null))
        const error = DisplayServer.file_dialog_show(title, folder || directory, name, false, mode, filters, answer, window ?? Number(DisplayServer.INVALID_WINDOW_ID))
        if (error) reject(new FileExchangeError('failed', `The system cannot open the dialog (${String(error)}).`))
        else unwatch = watchOwner(window, () => resolve(null))
      })
      if (!paths?.length) return null
      folder = folderOf(paths[0] ?? '')
      return paths
    } finally {
      unwatch()
      if (activated) nativeDesktop.yieldFocus()
    }
  }

  return {
    capability: 'files',
    pluginName: DESKTOP_PLUGIN_NAME,
    getStatus: () => ({
      capability: 'files',
      // Not on Linux without a desktop portal, and not in the game view of the editor.
      state: currentDesktopPlatform() !== 'other' && DisplayServer.has_feature(DisplayServer.Feature.FEATURE_NATIVE_DIALOG_FILE) ? 'supported' : 'unsupported-platform',
      pluginName: DESKTOP_PLUGIN_NAME,
    }),
    pickFiles: ({ accept = '', multiple = false, maxBytes = 0 }) =>
      oneByOne(async () => {
        const accepted = parseAccept(accept)
        const { FILE_DIALOG_MODE_OPEN_FILE: one, FILE_DIALOG_MODE_OPEN_FILES: several } = DisplayServer.FileDialogMode
        const paths = await ask(openTitle, multiple ? several : one, OS.get_system_dir(OS.SystemDir.SYSTEM_DIR_DOCUMENTS), '', dialogFilters(accepted.endings))
        return (paths ?? []).map((path): PickedFile => {
          const name = path.slice(path.lastIndexOf('/') + 1)
          // The user can type a name, and a filter for a type that is not known shows all files.
          if (!accepted.matches(name)) throw new FileExchangeError('wrong-type', `"${name}" is not a type that the app takes.`)
          const size = FileAccess.file_exists(path) ? Number(FileAccess.get_size(path)) : -1
          if (size < 0) throw new FileExchangeError('unreadable', `"${name}" cannot be read.`)
          if (maxBytes > 0 && size > maxBytes) throw new FileExchangeError('too-large', `"${name}" is larger than ${maxBytes} bytes.`)
          return { name, type: typeOfFileName(name), size, lastModified: Number(FileAccess.get_modified_time(path)) * 1000, path }
        })
      }),
    saveFile: ({ name, ask: choose, path }) =>
      oneByOne(async () => {
        const downloads = OS.get_system_dir(OS.SystemDir.SYSTEM_DIR_DOWNLOADS)
        const plain = safeFileName(name)
        if (!choose) {
          const location = freePath(downloads, plain)
          copyFile(path, location)
          return { saved: true, location }
        }
        const [location] = (await ask(saveTitle, DisplayServer.FileDialogMode.FILE_DIALOG_MODE_SAVE_FILE, downloads, plain, [])) ?? []
        if (!location) return { saved: false }
        copyFile(path, location)
        return { saved: true, location }
      }),
  }
}
