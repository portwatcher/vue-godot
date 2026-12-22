import { createDeviceCapabilityError, matchesRedirectPrefix } from '@vue-godot/device'
import type { AbortSignalLike, BrowserSessionAdapter, BrowserSessionResult } from '@vue-godot/device'
import { readNumber, readString } from '@vue-godot/device/native'
import { ANDROID_PLUGIN_NAME, nativeAndroid } from '../native/bridge.js'
import { isDeepLinkConfigured, readDeepLinkSettings } from '../settings.js'
import { androidStatus } from '../status.js'
import type { AndroidServicePart } from './part.js'

export interface AndroidBrowser extends AndroidServicePart {
  /** True when the link ended the open session. */
  takeLink(url: string): boolean
}

interface OpenPage {
  id: number
  redirectPrefixes: readonly string[]
  settle(result: BrowserSessionResult): void
  fail(error: unknown): void
}

function abortReason(signal: AbortSignalLike): unknown {
  if (signal.reason !== undefined) return signal.reason
  const error = new Error('The browser session was aborted.')
  error.name = 'AbortError'
  return error
}

export function createAndroidBrowser(): AndroidBrowser {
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
      nativeAndroid.openPage(page.id, url, toolbarColor)
    })
  }

  const adapter: BrowserSessionAdapter = {
    capability: 'browser-session',
    pluginName: ANDROID_PLUGIN_NAME,
    getStatus: () => androidStatus('browser-session'),
    async openSession({ url, redirectPrefixes, toolbarColor, signal }) {
      const settings = readDeepLinkSettings()
      const unknown = redirectPrefixes.filter((prefix) => !isDeepLinkConfigured(prefix, settings))
      if (unknown.length > 0) {
        throw createDeviceCapabilityError('export-misconfiguration', 'browser-session', {
          message: `Android does not open this app with ${unknown.join(', ')}: add the scheme to vue_godot_android/deep_links/schemes, or the https host to vue_godot_android/deep_links/hosts.`,
        })
      }
      return open(url, redirectPrefixes, toolbarColor, signal)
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
