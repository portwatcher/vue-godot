// Web pages over the app: sign-in and payment pages that come back with a
// link (openBrowserSession), and pages to read (openInAppBrowser).
import { isBrowserSessionAdapter } from './adapterGuards.js'
import type {
  AbortSignalLike,
  BrowserSessionAdapter,
  BrowserSessionResult,
} from './adapters.js'
import { createDeviceCapabilityError } from './errors.js'
import { deviceCapabilities, requireCapability } from './registry.js'

export type {
  AbortSignalLike,
  BrowserSessionResult,
} from './adapters.js'
export { matchesRedirectPrefix } from './utils/redirectPrefix.js'

export interface BrowserSessionOptions {
  /** An https (or, for local development, http) address. */
  url: string
  /**
   * The address, or addresses, that end the session, e.g. an https App Link
   * and a custom scheme as its fallback. See matchesRedirectPrefix(). iOS
   * ignores the https one beside a custom scheme.
   */
  redirectPrefix: string | readonly string[]
  /** Rejects the promise. It cannot close the page the user is looking at. */
  signal?: AbortSignalLike
  /** `#rrggbb`. */
  toolbarColor?: string
}

export function getRegisteredBrowserSessionAdapter(): BrowserSessionAdapter | null {
  const adapter = deviceCapabilities.getAdapter('browser-session')
  return isBrowserSessionAdapter(adapter) ? adapter : null
}

function requireWebUrl(url: string): string {
  const value = String(url)
  if (!/^https?:\/\/[^/?#\s]+/i.test(value)) {
    throw new TypeError('The page address must start with https:// or http://.')
  }
  return value
}

async function requireAdapter(): Promise<BrowserSessionAdapter> {
  await requireCapability('browser-session')
  const adapter = getRegisteredBrowserSessionAdapter()
  if (!adapter) throw createDeviceCapabilityError('missing-plugin', 'browser-session')
  return adapter
}

/**
 * Open a page and wait for its return link, or for the user to close it.
 *
 * The system may end the app while the page is open. The promise is then gone
 * and the link starts the app again: readInitialOpenUrl() returns it. Store
 * what is needed to finish (PKCE verifier, state) before the call.
 */
export async function openBrowserSession(
  options: BrowserSessionOptions,
): Promise<BrowserSessionResult> {
  const url = requireWebUrl(options.url)
  const redirectPrefixes = (
    typeof options.redirectPrefix === 'string'
      ? [options.redirectPrefix]
      : [...options.redirectPrefix]
  ).map(String)
  if (
    redirectPrefixes.length === 0 ||
    redirectPrefixes.some((prefix) => !/^[a-z][a-z0-9+.-]*:/i.test(prefix))
  ) {
    throw new TypeError(
      'redirectPrefix needs at least one address with a scheme, such as "https://example.com/auth" or "myapp://auth".',
    )
  }
  const adapter = await requireAdapter()
  return adapter.openSession({
    url,
    redirectPrefixes,
    signal: options.signal,
    toolbarColor: options.toolbarColor,
  })
}

/** Show a page over the app. Resolves when the user is back in the app. */
export async function openInAppBrowser(url: string): Promise<void> {
  const address = requireWebUrl(url)
  const adapter = await requireAdapter()
  await adapter.openPage(address)
}
