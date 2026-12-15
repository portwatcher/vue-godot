// Launch at login.
// - macOS 13+: SMAppService.mainAppService through the add-on. It works only
//   in an exported, signed .app (System Settings shows the bundle's name).
// - Linux: an XDG autostart entry (~/.config/autostart/<id>.desktop).
// - Windows: not implemented yet (typed unsupported-platform).
import { DirAccess, FileAccess, OS, ProjectSettings } from 'godot'
import { nativeDesktop } from '../native/bridge.js'
import { nativeFeatureError } from './errors.js'
import { currentDesktopPlatform, isExportedApp } from './os.js'

export type LaunchAtLoginStatus =
  | 'enabled'
  | 'not-registered'
  | 'requires-approval'
  | 'not-found'
  | 'unsupported'

export interface LaunchAtLoginOptions {
  /** Linux autostart file name and entry name. Default: the project name. */
  appId?: string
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

export function getLaunchAtLoginStatus(options: LaunchAtLoginOptions = {}): LaunchAtLoginStatus {
  const platform = currentDesktopPlatform()
  if (platform === 'macos') {
    if (!nativeDesktop.isAvailable()) return 'unsupported'
    const result = nativeDesktop.loginItemStatus()
    return result.ok ? result.status : 'unsupported'
  }
  if (platform === 'linux' && isExportedApp()) {
    return FileAccess.file_exists(linuxAutostartPath(options)) ? 'enabled' : 'not-registered'
  }
  return 'unsupported'
}

export async function setLaunchAtLogin(enabled: boolean, options: LaunchAtLoginOptions = {}): Promise<LaunchAtLoginStatus> {
  const platform = currentDesktopPlatform()
  if (platform === 'macos') {
    if (!nativeDesktop.hasFeature('launch-at-login')) throw nativeFeatureError('launch-at-login')
    const result = nativeDesktop.setLoginItem(enabled)
    if (!result.ok) {
      if (result.error === 'not-exported') {
        throw nativeFeatureError(
          'launch-at-login',
          'export-misconfiguration',
          'Launch at login works only in an exported, signed macOS app, not in an editor run.',
        )
      }
      throw nativeFeatureError('launch-at-login', 'unsupported-platform', `SMAppService refused: ${result.error}`)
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
