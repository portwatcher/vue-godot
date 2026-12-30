import { createDOMException } from '@vue-godot/browser'
import type { NativeServer } from './native.js'
import { encodeText } from './text.js'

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

/** The longest user name in a STUN message (RFC 8489). */
const MAX_USER_NAME_BYTES = 509

/** Null becomes the text `null`, as in a browser. */
const readText = (value: unknown): string | undefined =>
  value === undefined ? undefined : String(value)

/** Another value must be an error: this one can be there to hide the address of the device. */
export function readRelayOnly({ iceTransportPolicy = 'all' }: GodotRTCConfiguration): boolean {
  if (iceTransportPolicy !== 'all' && iceTransportPolicy !== 'relay') {
    throw new TypeError(
      `iceTransportPolicy is 'all' or 'relay', not '${String(iceTransportPolicy)}'.`,
    )
  }
  return iceTransportPolicy === 'relay'
}

export function readServers(
  configuration: GodotRTCConfiguration,
): NativeServer[] {
  return (configuration.iceServers ?? []).map((server) => {
    const urls = [server.urls].flat().map(String)
    const username = readText(server.username)
    const credential = readText(server.credential)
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
      if (!scheme.startsWith('turn')) continue
      if (!username || !credential) {
        throw createDOMException(
          'A TURN server needs a username and a credential.',
          'InvalidAccessError',
        )
      }
      if (encodeText(username).length > MAX_USER_NAME_BYTES) {
        throw createDOMException(
          'The username for a TURN server is too long.',
          'InvalidAccessError',
        )
      }
    }
    return { urls, username, credential }
  })
}

export const needsCertificates = (servers: readonly NativeServer[]): boolean =>
  servers.some(({ urls }) => urls.some((url) => /^turns:/i.test(url)))
