// The device package's SecureStorageAdapter on the macOS Keychain
// (generic passwords in the login keychain; service = app id, account = key).
import type { DeviceCapabilityStatus, SecureStorageAdapter } from '@vue-godot/device'
import { nativeDesktop } from '../native/bridge.js'
import { nativeFeatureError } from './errors.js'

export const DESKTOP_PLUGIN_NAME = 'vuegodot_desktop'

export function createKeychainSecureStorageAdapter(service: string): SecureStorageAdapter {
  const fail = (operation: string, error: string, code: number) =>
    nativeFeatureError('secure-storage', 'unsupported-platform', `Keychain ${operation} failed: ${error}${code ? ` (${code})` : ''}`)
  return {
    capability: 'secure-storage',
    pluginName: DESKTOP_PLUGIN_NAME,
    getStatus(): DeviceCapabilityStatus<'secure-storage'> {
      if (nativeDesktop.hasFeature('secure-storage')) {
        return { capability: 'secure-storage', state: 'supported', pluginName: DESKTOP_PLUGIN_NAME }
      }
      const error = nativeFeatureError('secure-storage')
      return { capability: 'secure-storage', state: error.code, message: error.message }
    },
    getItem(key) {
      const result = nativeDesktop.keychainGet(service, key)
      if (!result.ok) throw fail('read', result.error, result.code)
      return result.value
    },
    setItem(key, value) {
      const result = nativeDesktop.keychainSet(service, key, value)
      if (!result.ok) throw fail('write', result.error, result.code)
    },
    removeItem(key) {
      const result = nativeDesktop.keychainDelete(service, key)
      if (!result.ok) throw fail('delete', result.error, result.code)
    },
  }
}
