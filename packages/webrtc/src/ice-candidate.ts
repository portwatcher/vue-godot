export interface GodotRTCIceCandidateInit {
  candidate?: string
  sdpMid?: string | null
  sdpMLineIndex?: number | null
  usernameFragment?: string | null
}

/** What only the side that found the candidate knows. */
export interface LocalCandidateInfo {
  url?: string | null
  relayProtocol?: 'udp' | 'tcp' | 'tls' | null
}

export type GodotRTCIceCandidateType = 'host' | 'srflx' | 'prflx' | 'relay'

/** One address to reach a peer at. The parts of the text are null when it has none. */
export class GodotRTCIceCandidate {
  readonly candidate: string
  readonly sdpMid: string | null
  readonly sdpMLineIndex: number | null
  readonly usernameFragment: string | null
  readonly foundation: string | null = null
  readonly component: 'rtp' | 'rtcp' | null = null
  readonly protocol: 'udp' | 'tcp' | null = null
  readonly priority: number | null = null
  readonly address: string | null = null
  readonly port: number | null = null
  readonly type: GodotRTCIceCandidateType | null = null
  readonly tcpType: 'active' | 'passive' | 'so' | null = null
  readonly relatedAddress: string | null = null
  readonly relatedPort: number | null = null
  readonly url: string | null
  readonly relayProtocol: 'udp' | 'tcp' | 'tls' | null

  constructor(init: GodotRTCIceCandidateInit = {}, info: LocalCandidateInfo = {}) {
    this.candidate = init.candidate ?? ''
    this.sdpMid = init.sdpMid ?? null
    this.sdpMLineIndex = init.sdpMLineIndex ?? null
    if (this.sdpMid === null && this.sdpMLineIndex === null) {
      throw new TypeError('An ICE candidate needs sdpMid or sdpMLineIndex.')
    }
    this.url = info.url ?? null
    this.relayProtocol = info.relayProtocol ?? null

    const words = this.candidate.trim().split(/\s+/)
    const extra = new Map<string, string>()
    for (let at = 6; at + 1 < words.length; at += 2) {
      extra.set(words[at] ?? '', words[at + 1] ?? '')
    }
    this.usernameFragment = init.usernameFragment ?? extra.get('ufrag') ?? null
    const [foundation = '', component, protocol, priority, address, port] = words
    if (!foundation.startsWith('candidate:') || !port || !extra.has('typ')) return
    this.foundation = foundation.slice('candidate:'.length)
    this.component = component === '2' ? 'rtcp' : 'rtp'
    this.protocol = protocol?.toLowerCase() === 'tcp' ? 'tcp' : 'udp'
    this.priority = Number(priority)
    this.address = address ?? null
    this.port = Number(port)
    this.type = extra.get('typ') as GodotRTCIceCandidateType
    this.tcpType =
      (extra.get('tcptype') as 'active' | 'passive' | 'so' | undefined) ?? null
    this.relatedAddress = extra.get('raddr') ?? null
    this.relatedPort = extra.has('rport') ? Number(extra.get('rport')) : null
  }

  toJSON(): Required<GodotRTCIceCandidateInit> {
    const { candidate, sdpMid, sdpMLineIndex, usernameFragment } = this
    return { candidate, sdpMid, sdpMLineIndex, usernameFragment }
  }

  get [Symbol.toStringTag](): string {
    return 'RTCIceCandidate'
  }
}
