// The device package's SecureStorageAdapter on the macOS Keychain
// (generic passwords in the login keychain; service = app id, account = key).
//
// Every call is asynchronous. The add-on runs the SecItem call on its own
// serial queue, so a Keychain "allow access" prompt, which can stay open for
// as long as the user leaves it, holds neither the main thread nor the
// JavaScript job that asked. The answer arrives as the keychain_result signal
// on a later main-loop iteration and settles the Promise.
import type { DeviceCapabilityStatus, SecureStorageAdapter } from '@vue-godot/device'
import { nativeDesktop, readKeychainResult } from '../native/bridge.js'
import type { NativeKeychainResult } from '../native/bridge.js'
import { scheduler } from '../utils/scheduler.js'
import { nativeFeatureError } from './errors.js'

export const DESKTOP_PLUGIN_NAME = 'vuegodot_desktop'

export type SecureStorageOperation = 'read' | 'write' | 'delete'

/**
 * Why a Keychain request failed:
 * - `denied`: the user chose Deny in the "allow access" prompt (errSecAuthFailed, -25293).
 * - `cancelled`: the user cancelled a Keychain dialog (errSecUserCanceled, -128).
 * - `interaction-not-allowed`: macOS needed to ask but could not show a prompt,
 *   e.g. the screen is locked or there is no GUI session (errSecInteractionNotAllowed, -25308).
 * - `timeout`: no answer within `timeoutMs`; the Keychain call itself cannot be
 *   stopped and may still finish later (a write may still be stored).
 * - `failed`: any other status; `status` and the message say which.
 */
export type SecureStorageFailureReason = 'denied' | 'cancelled' | 'interaction-not-allowed' | 'timeout' | 'failed'

export class SecureStorageError extends Error {
  readonly reason: SecureStorageFailureReason
  readonly operation: SecureStorageOperation
  /** The macOS OSStatus; 0 for a timeout. */
  readonly status: number

  constructor(reason: SecureStorageFailureReason, operation: SecureStorageOperation, status: number, message: string) {
    super(message)
    this.name = 'SecureStorageError'
    this.reason = reason
    this.operation = operation
    this.status = status
    Object.setPrototypeOf(this, SecureStorageError.prototype)
  }
}

export function isSecureStorageError(value: unknown): value is SecureStorageError {
  return value instanceof SecureStorageError
}

/** Map a Keychain OSStatus to a failure reason. */
export function keychainFailureReason(status: number): SecureStorageFailureReason {
  switch (status) {
    case -25293: // errSecAuthFailed
      return 'denied'
    case -128: // errSecUserCanceled
      return 'cancelled'
    case -25308: // errSecInteractionNotAllowed
      return 'interaction-not-allowed'
    default:
      return 'failed'
  }
}

/** How long a request may wait for the user before it fails with `timeout`. */
export const DEFAULT_KEYCHAIN_TIMEOUT_MS = 60_000

export interface KeychainSecureStorageOptions {
  /**
   * Fail a request with reason `timeout` after this many milliseconds.
   * 0 waits for as long as macOS keeps the prompt open. Default 60 000.
   */
  timeoutMs?: number
}

/**
 * Start one Keychain request and settle with its result. Requests run one at
 * a time in the order they are made, so a request queued behind an open
 * prompt waits for it (and its own timeout keeps running).
 */
function keychainRequest(
  operation: SecureStorageOperation,
  start: () => number,
  timeoutMs: number,
): Promise<NativeKeychainResult> {
  return new Promise((resolve, reject) => {
    let request = 0
    let settled = false
    let cancelTimeout: () => void = () => undefined
    const early = new Map<number, unknown>()
    const settle = (value: unknown) => {
      settled = true
      disconnect()
      cancelTimeout()
      const result = readKeychainResult(value)
      if (result.ok) {
        resolve(result)
        return
      }
      const reason = keychainFailureReason(result.code)
      reject(
        new SecureStorageError(
          reason,
          operation,
          result.code,
          `Keychain ${operation} failed (${reason}): ${result.error}${result.code ? ` (${result.code})` : ''}`,
        ),
      )
    }
    const disconnect = nativeDesktop.connect('keychain_result', (id: unknown, value: unknown) => {
      if (settled) return
      if (request === 0) early.set(Number(id), value) // answered before start() returned
      else if (Number(id) === request) settle(value)
    })
    request = start()
    if (request <= 0) {
      settled = true
      disconnect()
      reject(nativeFeatureError('secure-storage'))
      return
    }
    if (early.has(request)) {
      settle(early.get(request))
      return
    }
    if (timeoutMs > 0) {
      cancelTimeout = scheduler().after(timeoutMs, () => {
        if (settled) return
        settled = true
        disconnect()
        reject(
          new SecureStorageError(
            'timeout',
            operation,
            0,
            `Keychain ${operation} got no answer within ${timeoutMs} ms (is a Keychain prompt still open?)`,
          ),
        )
      })
    }
  })
}

export function createKeychainSecureStorageAdapter(
  service: string,
  options: KeychainSecureStorageOptions = {},
): SecureStorageAdapter {
  const timeoutMs = Math.max(0, options.timeoutMs ?? DEFAULT_KEYCHAIN_TIMEOUT_MS)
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
    async getItem(key) {
      const result = await keychainRequest('read', () => nativeDesktop.keychainGetAsync(service, key), timeoutMs)
      return result.found ? result.value : null
    },
    async setItem(key, value) {
      await keychainRequest('write', () => nativeDesktop.keychainSetAsync(service, key, value), timeoutMs)
    },
    async removeItem(key) {
      await keychainRequest('delete', () => nativeDesktop.keychainDeleteAsync(service, key), timeoutMs)
    },
  }
}
