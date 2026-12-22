import { isSecureStorageAdapter } from './adapterGuards.js'
import type { SecureStorageAdapter } from './adapters.js'
import { createDeviceCapabilityError } from './errors.js'
import { deviceCapabilities, requireCapability } from './registry.js'

export type SecureStorageOperation = 'read' | 'write' | 'delete'

/**
 * Why a secure storage request failed. Not every platform gives every reason.
 * - `key-lost` (Android): the item exists, but the key that encrypted it does
 *   not (the Keystore was cleared, or the file came from another phone). The
 *   value cannot be recovered: treat it as absent, e.g. sign in again. Writing
 *   or removing the item works.
 * - `locked` (Android): the key cannot be used until the user unlocks the device.
 * - `denied`: the user chose Deny in the "allow access" prompt (macOS:
 *   errSecAuthFailed, -25293).
 * - `cancelled`: the user cancelled a dialog (macOS: errSecUserCanceled, -128).
 * - `interaction-required`: the request ran without a prompt and the system
 *   would have had to ask the user (macOS, `allowPrompt: false`); nothing was
 *   shown. Run it again with the prompt allowed after a user action.
 * - `interaction-not-allowed`: the system needed to ask but could not show a
 *   prompt, e.g. the screen is locked or there is no GUI session (macOS:
 *   errSecInteractionNotAllowed, -25308).
 * - `timeout`: no answer in time; the request itself cannot be stopped and may
 *   still finish later (a write may still be stored).
 * - `insecure-permissions` (file backend of `@vue-godot/desktop`): the
 *   directory or the file is open to other users and was not narrowed.
 * - `failed`: anything else; the message says what.
 */
export type SecureStorageFailureReason =
  | 'key-lost'
  | 'locked'
  | 'denied'
  | 'cancelled'
  | 'interaction-required'
  | 'interaction-not-allowed'
  | 'timeout'
  | 'insecure-permissions'
  | 'failed'

export class SecureStorageError extends Error {
  readonly reason: SecureStorageFailureReason
  readonly operation: SecureStorageOperation
  /** The system's status code (macOS: OSStatus); 0 when there is none. */
  readonly status: number

  constructor(
    reason: SecureStorageFailureReason,
    operation: SecureStorageOperation,
    status: number,
    message: string,
  ) {
    super(message)
    this.name = 'SecureStorageError'
    this.reason = reason
    this.operation = operation
    this.status = status
    Object.setPrototypeOf(this, SecureStorageError.prototype)
  }
}

export function isSecureStorageError(
  value: unknown,
): value is SecureStorageError {
  return value instanceof SecureStorageError
}

export function getRegisteredSecureStorageAdapter(): SecureStorageAdapter | null {
  const adapter = deviceCapabilities.getAdapter('secure-storage')
  return isSecureStorageAdapter(adapter) ? adapter : null
}

async function requireSecureStorageAdapter(): Promise<SecureStorageAdapter> {
  const adapter = getRegisteredSecureStorageAdapter()
  if (!adapter) {
    if (deviceCapabilities.getAdapter('secure-storage')) {
      // A platform package knows why there is no storage.
      await requireCapability('secure-storage')
    }
    throw createDeviceCapabilityError('missing-plugin', 'secure-storage', {
      message:
        'No secure storage adapter is registered. Register a @vue-godot/device SecureStorageAdapter before storing secrets.',
    })
  }

  await requireCapability('secure-storage')
  return adapter
}

export async function getSecureItem(key: string): Promise<string | null> {
  const adapter = await requireSecureStorageAdapter()
  const value = await adapter.getItem(String(key))
  return typeof value === 'string' ? value : null
}

export async function setSecureItem(
  key: string,
  value: string,
): Promise<void> {
  const adapter = await requireSecureStorageAdapter()
  await adapter.setItem(String(key), String(value))
}

export async function removeSecureItem(key: string): Promise<void> {
  const adapter = await requireSecureStorageAdapter()
  await adapter.removeItem(String(key))
}
