// A human-readable name of this computer, e.g. to label a sign-in session
// ("Jury's MacBook Pro"). macOS: the computer name from System Settings
// (vuegodot_desktop add-on). Windows: COMPUTERNAME. Linux: /etc/hostname or
// HOSTNAME. Otherwise a typed unsupported-platform / missing-plugin error.
import { FileAccess, OS } from 'godot'
import { nativeDesktop } from '../native/bridge.js'
import { nativeFeatureError } from './errors.js'
import { currentDesktopPlatform } from './os.js'

export type DeviceNameSource = 'computer-name' | 'environment' | 'hostname-file'

export interface DeviceName {
  name: string
  source: DeviceNameSource
}

/** Trim, drop control characters, collapse white space. */
export function cleanDeviceName(value: string): string {
  return value.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim()
}

function environment(name: string): string {
  try {
    return cleanDeviceName(String(OS.get_environment(name) ?? ''))
  } catch {
    return ''
  }
}

function hostnameFile(): string {
  try {
    return FileAccess.file_exists('/etc/hostname') ? cleanDeviceName(FileAccess.get_file_as_string('/etc/hostname')) : ''
  } catch {
    return ''
  }
}

/** The best available device name with where it came from. */
export function getDeviceNameInfo(): DeviceName {
  const platform = currentDesktopPlatform()
  if (platform === 'macos') {
    const name = cleanDeviceName(nativeDesktop.computerName())
    if (name) return { name, source: 'computer-name' }
    throw nativeFeatureError('device-name')
  }
  if (platform === 'windows') {
    const name = environment('COMPUTERNAME')
    if (name) return { name, source: 'environment' }
  }
  if (platform === 'linux') {
    const fromFile = hostnameFile()
    if (fromFile) return { name: fromFile, source: 'hostname-file' }
    const fromEnvironment = environment('HOSTNAME')
    if (fromEnvironment) return { name: fromEnvironment, source: 'environment' }
  }
  throw nativeFeatureError('device-name', 'unsupported-platform', `No device name is available on ${platform}.`)
}

/** The best available device name (throws a DeviceCapabilityError when there is none). */
export function getDeviceName(): string {
  return getDeviceNameInfo().name
}
