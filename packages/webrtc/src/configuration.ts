import { createDOMException } from '@vue-godot/browser'
import type { NativeServer } from './native.js'

export interface GodotRTCIceServer {
  urls: string | string[]
  username?: string
  credential?: string
}

export interface GodotRTCConfiguration {
  iceServers?: GodotRTCIceServer[]
  /** `relay`: only through TURN servers, so the other side never sees an address of this device. */
  iceTransportPolicy?: 'all' | 'relay'
  /** All media lines share one transport here, whatever this says. */
  bundlePolicy?: 'balanced' | 'max-compat' | 'max-bundle'
  rtcpMuxPolicy?: 'require'
  /** Has no effect: the search for addresses starts with `setLocalDescription()`. */
  iceCandidatePoolSize?: number
}

export function readServers(
  configuration: GodotRTCConfiguration,
): NativeServer[] {
  return (configuration.iceServers ?? []).map((server) => {
    const urls = [server.urls].flat()
    if (urls.length === 0) {
      throw createDOMException('An ICE server needs a URL.', 'SyntaxError')
    }
    for (const url of urls) {
      const scheme = /^(stuns?|turns?):[^/\s]/i.exec(url)?.[1]?.toLowerCase()
      if (!scheme) {
        throw createDOMException(
          `'${url}' is not a valid STUN or TURN URL.`,
          'SyntaxError',
        )
      }
      if (
        scheme.startsWith('turn') &&
        (server.username === undefined || server.credential === undefined)
      ) {
        throw createDOMException(
          'A TURN server needs a username and a credential.',
          'InvalidAccessError',
        )
      }
    }
    return {
      urls,
      username: server.username,
      credential: server.credential,
    }
  })
}

export const needsCertificates = (servers: readonly NativeServer[]): boolean =>
  servers.some(({ urls }) => urls.some((url) => /^turns:/i.test(url)))
