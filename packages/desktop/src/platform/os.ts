// Which desktop platform the app runs on, from Godot feature tags.
import { OS } from 'godot'

export type DesktopPlatform = 'macos' | 'windows' | 'linux' | 'other'

export function currentDesktopPlatform(): DesktopPlatform {
  try {
    if (OS.has_feature('macos')) return 'macos'
    if (OS.has_feature('windows')) return 'windows'
    if (OS.has_feature('linux') || OS.has_feature('bsd')) return 'linux'
  } catch {
    // Not inside Godot.
  }
  return 'other'
}

/** True in an exported app (export template), false in the editor run. */
export function isExportedApp(): boolean {
  try {
    return OS.has_feature('template')
  } catch {
    return false
  }
}
