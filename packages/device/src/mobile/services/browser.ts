import { createDeviceCapabilityError, matchesRedirectPrefix } from '../../index.js'
import type { AbortSignalLike, BrowserSessionAdapter, BrowserSessionResult } from '../../index.js'
import { readNumber, readString } from '../../native.js'
import { abortReason } from '../native/abort.js'
import { isDeepLinkConfigured } from '../settings.js'
import type { MobilePlatform } from '../platform.js'
import type { MobileServicePart } from './part.js'

export interface MobileBrowser extends MobileServicePart {
  /** True when the link ended the open session. */
  takeLink(url: string): boolean
}

interface OpenPage {
  id: number
  redirectPrefixes: readonly string[]
  settle(result: BrowserSessionResult): void
  fail(error: unknown): void
}

export function createBrowser({ os, native, setup, status, pluginName }: MobilePlatform): MobileBrowser {
  let nextId = 1
  let page: OpenPage | null = null

  const open = (
    url: string,
    redirectPrefixes: readonly string[],
    toolbarColor = '',
    signal?: AbortSignalLike,
  ): Promise<BrowserSessionResult> => {
    if (page) return Promise.reject(new Error('A web page is already open.'))
    if (signal?.aborted) return Promise.reject(abortReason(signal))
    return new Promise((resolve, reject) => {
      const finish = () => {
        page = null
        signal?.removeEventListener('abort', onAbort)
      }
      const onAbort = () => {
        finish()
        reject(signal ? abortReason(signal) : undefined)
      }
      page = {
        id: nextId++,
        redirectPrefixes,
        settle(result) {
          finish()
          resolve(result)
        },
        fail(error) {
          finish()
          reject(error)
        },
      }
      signal?.addEventListener('abort', onAbort)
      native.openPage(page.id, url, toolbarColor, redirectPrefixes)
    })
  }

  const adapter: BrowserSessionAdapter = {
    capability: 'browser-session',
    pluginName,
    getStatus: () => status('browser-session'),
    async openSession({ url, redirectPrefixes, toolbarColor, signal }) {
      const settings = setup.readDeepLinks()
      // One list for both phones can have an https link beside the scheme. Where nothing can be set for it,
      // it is no mistake; every other prefix must be set, and one must be left.
      const possible = setup.customSchemesOnly ? redirectPrefixes.filter((prefix) => !/^https:/i.test(prefix)) : redirectPrefixes
      const prefixes = possible.length > 0 ? possible : redirectPrefixes
      const unknown = prefixes.filter((prefix) => !isDeepLinkConfigured(prefix, settings))
      if (unknown.length > 0) {
        throw createDeviceCapabilityError('export-misconfiguration', 'browser-session', {
          message: `${os} does not open this app with ${unknown.join(', ')}: ${setup.deepLinkHelp} and export again.`,
        })
      }
      return open(url, prefixes, toolbarColor, signal)
    },
    async openPage(url) {
      await open(url, [])
    },
  }

  return {
    adapter,
    takeLink(url) {
      if (!page?.redirectPrefixes.some((prefix) => matchesRedirectPrefix(url, prefix))) return false
      page.settle({ type: 'redirect', url })
      return true
    },
    events: {
      browser(data) {
        if (!page || readNumber(data, 'id') !== page.id) return
        if (readString(data, 'state') === 'failed') page.fail(new Error(`The web page could not be opened: ${readString(data, 'error')}`))
        else page.settle({ type: 'dismissed' })
      },
    },
  }
}
