// Generic OAuth-style helpers for native sign-in through the system browser
// (RFC 8252 with PKCE, RFC 7636). No service URL lives here: the app builds
// its own authorization URL from the values this module returns.
import { base64UrlEncode, digestSync, getRandomValues } from '@vue-godot/browser'
import { openExternalUrl } from '@vue-godot/device/system'
import { activateApp } from '../platform/app.js'
import { startLoopbackRedirectReceiver } from './receiver.js'
import type { LoopbackRedirectOptions, LoopbackRedirectResult } from './receiver.js'

export interface PkcePair {
  /** 43–128 characters of [A-Za-z0-9-._~] (here base64url). */
  verifier: string
  /** base64url without padding of SHA-256(ASCII(verifier)). */
  challenge: string
  method: 'S256'
}

/**
 * PKCE S256 pair. `verifierBytes` 32 (default) gives a 43-character verifier;
 * 96 gives the maximum of 128 characters.
 */
export function createPkcePair(options: { verifierBytes?: number } = {}): PkcePair {
  const bytes = options.verifierBytes ?? 32
  if (!Number.isInteger(bytes) || bytes < 32 || bytes > 96) {
    throw new RangeError('verifierBytes must be an integer from 32 to 96 (43 to 128 characters).')
  }
  const verifier = base64UrlEncode(getRandomValues(new Uint8Array(bytes)))
  return { verifier, challenge: createPkceChallenge(verifier), method: 'S256' }
}

/** S256 challenge of an existing verifier. */
export function createPkceChallenge(verifier: string): string {
  if (!/^[A-Za-z0-9\-._~]{43,128}$/.test(verifier)) {
    throw new TypeError('A PKCE code verifier has 43 to 128 characters of [A-Za-z0-9-._~].')
  }
  const ascii = new Uint8Array(verifier.length)
  for (let i = 0; i < verifier.length; i++) ascii[i] = verifier.charCodeAt(i)
  return base64UrlEncode(digestSync('SHA-256', ascii))
}

/** Random `state` value: base64url of `bytes` random bytes (32 → 43 characters). */
export function createOAuthState(bytes = 32): string {
  if (!Number.isInteger(bytes) || bytes < 12 || bytes > 96) throw new RangeError('state bytes must be from 12 to 96')
  return base64UrlEncode(getRandomValues(new Uint8Array(bytes)))
}

export class OAuthRedirectError extends Error {
  /** `error` from the redirect, or `state_mismatch` / `invalid_response`. */
  readonly error: string
  readonly description: string
  readonly redirect: LoopbackRedirectResult | null

  constructor(error: string, description: string, redirect: LoopbackRedirectResult | null) {
    super(description ? `${error}: ${description}` : error)
    this.name = 'OAuthRedirectError'
    this.error = error
    this.description = description
    this.redirect = redirect
    Object.setPrototypeOf(this, OAuthRedirectError.prototype)
  }
}

export interface AuthorizationUrlInput {
  redirectUri: string
  port: number
  state: string
  codeChallenge: string
  codeChallengeMethod: 'S256'
}

export interface LoopbackAuthorizationOptions extends LoopbackRedirectOptions {
  buildAuthorizeUrl: (input: AuthorizationUrlInput) => string
  /** Opens the system browser. Default: openExternalUrl (OS.shell_open). */
  open?: (url: string) => void | Promise<void>
  /** Bring the app to the front after the redirect. Default true. */
  activateOnRedirect?: boolean
  /** Called once the receiver listens, before the browser opens. */
  onListening?: (receiver: { port: number; redirectUri: string }) => void
}

export interface LoopbackAuthorizationResult {
  code: string
  state: string
  codeVerifier: string
  redirectUri: string
  port: number
  redirect: LoopbackRedirectResult
}

/**
 * Full browser sign-in round trip: PKCE pair and state, loopback receiver,
 * system browser, state check, app to the front. The app then exchanges
 * `code` + `codeVerifier` with its own server.
 */
export async function runLoopbackAuthorization(options: LoopbackAuthorizationOptions): Promise<LoopbackAuthorizationResult> {
  const pkce = createPkcePair()
  const state = createOAuthState()
  const receiver = await startLoopbackRedirectReceiver(options)
  try {
    options.onListening?.({ port: receiver.port, redirectUri: receiver.redirectUri })
    const url = options.buildAuthorizeUrl({
      redirectUri: receiver.redirectUri,
      port: receiver.port,
      state,
      codeChallenge: pkce.challenge,
      codeChallengeMethod: 'S256',
    })
    await (options.open ?? ((target: string) => openExternalUrl(target)))(url)
    const redirect = await receiver.wait()
    if (options.activateOnRedirect !== false) {
      try {
        activateApp()
      } catch {
        // Bringing the app forward is best effort.
      }
    }
    if (redirect.params['state'] !== state) {
      throw new OAuthRedirectError('state_mismatch', 'The redirect does not carry the state of this sign-in.', redirect)
    }
    if (redirect.params['error']) {
      throw new OAuthRedirectError(redirect.params['error'], redirect.params['error_description'] ?? '', redirect)
    }
    const code = redirect.params['code']
    if (!code) throw new OAuthRedirectError('invalid_response', 'The redirect has neither code nor error.', redirect)
    return { code, state, codeVerifier: pkce.verifier, redirectUri: receiver.redirectUri, port: receiver.port, redirect }
  } finally {
    receiver.close()
  }
}
