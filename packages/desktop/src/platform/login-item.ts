// Launch at login.
// - macOS 13+: SMAppService.mainAppService through the add-on. It works only
//   in an exported, signed .app (System Settings shows the bundle's name).
//   Asking SMAppService costs 100-300 ms for an exported app, so the add-on
//   caches the status and refreshes it in the background (at start, when the
//   app becomes active, after a change, at most every 5 s on a read);
//   getLaunchAtLoginStatus() reads the cache, onLaunchAtLoginStatusChange()
//   reports changes.
// - Linux: an XDG autostart entry (~/.config/autostart/<id>.desktop).
// - Windows: a value of the user's Run key through the add-on, in an exported
//   app. A value of the same name with another command is never changed.
import { DirAccess, FileAccess, OS, ProjectSettings } from 'godot'
import { loginStatus, nativeDesktop } from '../native/bridge.js'
import type { NativeLoginEntry } from '../native/bridge.js'
import { nativeFeatureError } from './errors.js'
import { currentDesktopPlatform, isExportedApp } from './os.js'

export type LaunchAtLoginStatus =
  | 'enabled'
  | 'not-registered'
  | 'requires-approval'
  | 'not-found'
  | 'unsupported'

export interface LaunchAtLoginOptions {
  /** Linux: autostart file name and entry name; Windows: name of the Run value. Default: the project name. */
  appId?: string
  /** Windows: the program to start, for an app that a launcher starts. Default: this program. */
  executable?: string
}

function projectName(): string {
  try {
    return String(ProjectSettings.get_setting('application/config/name', 'vue-godot-app'))
  } catch {
    return 'vue-godot-app'
  }
}

export function linuxAutostartFileName(appId: string): string {
  return `${appId.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'vue-godot-app'}.desktop`
}

/** Contents of an XDG autostart entry. */
export function linuxAutostartEntry(name: string, executable: string): string {
  const quoted = `"${executable.replace(/(["`$\\])/g, '\\$1')}"`
  return ['[Desktop Entry]', 'Type=Application', `Name=${name.replace(/[\r\n]/g, ' ')}`, `Exec=${quoted}`, 'X-GNOME-Autostart-enabled=true', ''].join('\n')
}

function linuxAutostartPath(options: LaunchAtLoginOptions): string {
  const configHome = OS.get_environment('XDG_CONFIG_HOME') || `${OS.get_environment('HOME')}/.config`
  return `${configHome}/autostart/${linuxAutostartFileName(options.appId ?? projectName())}`
}

function windowsEntry(options: LaunchAtLoginOptions): NativeLoginEntry {
  return { name: options.appId ?? projectName(), executable: options.executable ?? '' }
}

export function getLaunchAtLoginStatus(options: LaunchAtLoginOptions = {}): LaunchAtLoginStatus {
  const platform = currentDesktopPlatform()
  if (platform === 'macos') {
    if (!nativeDesktop.isAvailable()) return 'unsupported'
    const result = nativeDesktop.loginItemStatus()
    return result.ok ? result.status : 'unsupported'
  }
  if (platform === 'windows' && nativeDesktop.hasFeature('launch-at-login')) {
    const result = nativeDesktop.loginItemStatus(windowsEntry(options))
    return result.ok ? result.status : 'unsupported'
  }
  if (platform === 'linux' && isExportedApp()) {
    return FileAccess.file_exists(linuxAutostartPath(options)) ? 'enabled' : 'not-registered'
  }
  return 'unsupported'
}

/**
 * Call `handler` when the launch-at-login status changes, also when the user
 * changes it in System Settings (seen when the app becomes active). macOS
 * only; elsewhere it never fires. Returns a function that stops it.
 */
export function onLaunchAtLoginStatusChange(handler: (status: LaunchAtLoginStatus) => void): () => void {
  if (currentDesktopPlatform() !== 'macos') return () => undefined
  return nativeDesktop.connect('login_item_status_changed', (status: unknown) => handler(loginStatus(String(status))))
}

export async function setLaunchAtLogin(enabled: boolean, options: LaunchAtLoginOptions = {}): Promise<LaunchAtLoginStatus> {
  const platform = currentDesktopPlatform()
  if (platform === 'macos' || platform === 'windows') {
    if (!nativeDesktop.hasFeature('launch-at-login')) throw nativeFeatureError('launch-at-login')
    const result = nativeDesktop.setLoginItem(enabled, platform === 'windows' ? windowsEntry(options) : undefined)
    if (!result.ok) {
      if (result.error === 'not-exported') {
        throw nativeFeatureError(
          'launch-at-login',
          'export-misconfiguration',
          'Launch at login works only in an exported app (macOS: also signed), not in an editor run.',
        )
      }
      throw nativeFeatureError('launch-at-login', 'unsupported-platform', `The system refused: ${result.error}`)
    }
    return result.status
  }
  if (platform === 'linux') {
    if (!isExportedApp()) {
      throw nativeFeatureError('launch-at-login', 'export-misconfiguration', 'Launch at login works only in an exported app.')
    }
    const path = linuxAutostartPath(options)
    if (enabled) {
      DirAccess.make_dir_recursive_absolute(path.slice(0, path.lastIndexOf('/')))
      const file = FileAccess.open(path, FileAccess.ModeFlags.WRITE)
      if (!file) throw nativeFeatureError('launch-at-login', 'unsupported-platform', `Cannot write ${path}`)
      file.store_string(linuxAutostartEntry(options.appId ?? projectName(), OS.get_executable_path()))
      file.close()
    } else if (FileAccess.file_exists(path)) {
      DirAccess.remove_absolute(path)
    }
    return getLaunchAtLoginStatus(options)
  }
  throw nativeFeatureError('launch-at-login')
}
