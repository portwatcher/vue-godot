// The device package's SecureStorageAdapter on the macOS Keychain
// (generic passwords in the login keychain; service = app id, account = key).
//
// Every call is asynchronous. The add-on runs the SecItem call on its own
// serial queue, so a Keychain "allow access" prompt, which can stay open for
// as long as the user leaves it, holds neither the main thread nor the
// JavaScript job that asked. The answer arrives as the keychain_result signal
// on a later main-loop iteration and settles the Promise.
//
// A Keychain prompt takes the front from the app, and when it closes macOS
// gives the front to the most recent regular app, not to an accessory app
// (see the README). So the app decides when a prompt may show: with
// `allowPrompt: false` (or readKeychainWithoutPrompt) a request that would
// need one fails with `interaction-required` instead, and the app asks again
// after a user action.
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
 * - `interaction-required`: the request ran without a prompt (`allowPrompt: false`)
 *   and macOS would have had to ask the user (errSecInteractionNotAllowed, -25308);
 *   nothing was shown. Run it again with the prompt allowed after a user action.
 * - `interaction-not-allowed`: macOS needed to ask but could not show a prompt,
 *   e.g. the screen is locked or there is no GUI session (errSecInteractionNotAllowed, -25308).
 * - `timeout`: no answer within `timeoutMs`; the Keychain call itself cannot be
 *   stopped and may still finish later (a write may still be stored).
 * - `insecure-permissions` (file backend): the directory or the file is open to
 *   other users and was not narrowed (policy `refuse`, or the change failed).
 * - `failed`: any other status; `status` and the message say which.
 */
export type SecureStorageFailureReason =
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
  /**
   * false: a request that would need the Keychain "allow access" prompt fails
   * with reason `interaction-required` and shows nothing (add-on 0.0.4+,
   * feature `keychain-interaction-control`; with an older add-on such an
   * adapter rejects every request). Default true: the prompt may show.
   */
  allowPrompt?: boolean
}

/**
 * Start one Keychain request and settle with its result. Requests run one at
 * a time in the order they are made, so a request queued behind an open
 * prompt waits for it (and its own timeout keeps running).
 */
function keychainRequest(
  operation: SecureStorageOperation,
  start: (allowInteraction: boolean) => number,
  timeoutMs: number,
  allowPrompt: boolean,
): Promise<NativeKeychainResult> {
  if (!allowPrompt && !nativeDesktop.hasFeature('keychain-interaction-control')) {
    // An older add-on would show the prompt: refuse instead.
    return Promise.reject(nativeFeatureError('keychain-interaction-control'))
  }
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
      const reason = result.interactionRequired ? 'interaction-required' : keychainFailureReason(result.code)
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
    request = start(allowPrompt)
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
  const allowPrompt = options.allowPrompt !== false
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
      const result = await keychainRequest('read', (allow) => nativeDesktop.keychainGetAsync(service, key, allow), timeoutMs, allowPrompt)
      return result.found ? result.value : null
    },
    async setItem(key, value) {
      await keychainRequest('write', (allow) => nativeDesktop.keychainSetAsync(service, key, value, allow), timeoutMs, allowPrompt)
    },
    async removeItem(key) {
      await keychainRequest('delete', (allow) => nativeDesktop.keychainDeleteAsync(service, key, allow), timeoutMs, allowPrompt)
    },
  }
}

/** What a read without a prompt found. */
export type KeychainReadWithoutPrompt =
  | { state: 'found'; value: string }
  | { state: 'not-found' }
  /** macOS would have to ask the user (nothing was shown). */
  | { state: 'interaction-required' }

/**
 * Read one item without ever showing the Keychain prompt (add-on 0.0.4+,
 * feature `keychain-interaction-control`). `interaction-required` means a
 * read with the prompt allowed would show it: do that after a user action.
 * Other failures reject with SecureStorageError.
 */
export async function readKeychainWithoutPrompt(
  service: string,
  key: string,
  options: Pick<KeychainSecureStorageOptions, 'timeoutMs'> = {},
): Promise<KeychainReadWithoutPrompt> {
  const timeoutMs = Math.max(0, options.timeoutMs ?? DEFAULT_KEYCHAIN_TIMEOUT_MS)
  try {
    const result = await keychainRequest('read', (allow) => nativeDesktop.keychainGetAsync(service, key, allow), timeoutMs, false)
    return result.found && result.value !== null ? { state: 'found', value: result.value } : { state: 'not-found' }
  } catch (error) {
    if (isSecureStorageError(error) && error.reason === 'interaction-required') return { state: 'interaction-required' }
    throw error
  }
}
