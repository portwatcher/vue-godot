/** Makes the report of `getStats()` from the numbers of the native core. */
import type {
  MediaKind,
  NativeCandidateStats,
  NativeStats,
} from './native.js'

export interface GodotRTCStats {
  id: string
  type: string
  timestamp: number
  [name: string]: unknown
}

export type GodotRTCStatsReport = ReadonlyMap<string, GodotRTCStats>

export interface StatsContext {
  now: number
  /** The kinds of the media lines, by their `mid`. */
  kinds: ReadonlyMap<string, { kind: MediaKind; track: string }>
  channels: ReadonlyMap<number, { id: number | null; state: string }>
  channelsOpened: number
  channelsClosed: number
  iceState: string
  dtlsState: string
  /** Only the numbers of this media line, for `getStats(track)` and `sender.getStats()`. */
  only?: { mid: string | null; side: 'inbound' | 'outbound' }
}

const TRANSPORT = 'T'
const CLOCK_RATE: Record<MediaKind, number> = { audio: 48000, video: 90000 }

const placeOf = ({ address, port }: NativeCandidateStats): string =>
  address.includes(':') ? `[${address}]:${port}` : `${address}:${port}`

export function makeReport(
  stats: NativeStats,
  context: StatsContext,
): GodotRTCStatsReport {
  const report = new Map<string, GodotRTCStats>()
  const timestamp = context.now - (stats.age ?? 0)
  const add = (id: string, type: string, values: Record<string, unknown>) => {
    const entry: GodotRTCStats = { id, type, timestamp }
    for (const [name, value] of Object.entries(values)) {
      // A number that is not known is not in the report.
      if (value !== undefined && value !== null) entry[name] = value
    }
    report.set(id, entry)
  }

  const { only } = context
  if (!only) {
    add('P', 'peer-connection', {
      dataChannelsOpened: context.channelsOpened,
      dataChannelsClosed: context.channelsClosed,
    })
  }

  const candidates = new Map<string, string>()
  for (const side of ['local', 'remote'] as const) {
    stats[side].forEach((candidate, index) => {
      const id = `${side === 'local' ? 'L' : 'R'}${index}`
      candidates.set(`${side} ${placeOf(candidate)}`, id)
      add(id, `${side}-candidate`, {
        transportId: TRANSPORT,
        address: candidate.address,
        ip: candidate.address,
        port: candidate.port,
        protocol: 'udp',
        candidateType: candidate.type,
        priority: candidate.priority,
        url: candidate.url,
        relayProtocol: candidate.relayProtocol,
      })
    })
  }
  const { pair } = stats
  if (pair) {
    // The address of the other side can be one that it did not tell: a new NAT entry.
    const remote = candidates.get(`remote ${pair.remote}`) ?? 'RP'
    if (remote === 'RP') {
      const at = pair.remote.lastIndexOf(':')
      const address = pair.remote.slice(0, at).replace(/^\[|\]$/g, '')
      add(remote, 'remote-candidate', {
        transportId: TRANSPORT,
        address,
        ip: address,
        port: Number(pair.remote.slice(at + 1)),
        protocol: 'udp',
        candidateType: 'prflx',
      })
    }
    add('CP', 'candidate-pair', {
      transportId: TRANSPORT,
      localCandidateId: candidates.get(`local ${pair.local}`),
      remoteCandidateId: remote,
      state: 'succeeded',
      nominated: true,
      bytesSent: stats.bytesSent,
      bytesReceived: stats.bytesReceived,
      currentRoundTripTime: pair.roundTripTime,
      totalRoundTripTime: pair.totalRoundTripTime,
      responsesReceived: pair.responsesReceived,
    })
  }
  add(TRANSPORT, 'transport', {
    bytesSent: stats.bytesSent,
    bytesReceived: stats.bytesReceived,
    dtlsState: context.dtlsState,
    iceState: context.iceState,
    selectedCandidatePairId: pair ? 'CP' : undefined,
  })

  for (const side of ['inbound', 'outbound'] as const) {
    for (const line of stats[side]) {
      if (only && (only.side !== side || only.mid !== line.mid)) continue
      const media = context.kinds.get(line.mid)
      const kind = media?.kind ?? 'audio'
      const inbound = side === 'inbound'
      add(`${inbound ? 'I' : 'O'}${line.mid}`, `${side}-rtp`, {
        transportId: TRANSPORT,
        mid: line.mid,
        kind,
        mediaType: kind,
        [inbound ? 'bytesReceived' : 'bytesSent']: line.bytes,
        [inbound ? 'packetsReceived' : 'packetsSent']: line.packets,
        trackIdentifier: inbound ? media?.track : undefined,
        jitter:
          line.jitter === undefined ? undefined : line.jitter / CLOCK_RATE[kind],
        nackCount: line.nacks,
        ...(kind === 'video' && { pliCount: line.plis, firCount: line.firs }),
        ...(line.video && {
          framesDecoded: line.video.decoded,
          keyFramesDecoded: line.video.keyFrames,
          framesDropped: line.video.dropped,
          frameWidth: line.video.width || undefined,
          frameHeight: line.video.height || undefined,
        }),
        ...(line.audio && {
          totalSamplesReceived: line.audio.samples,
          concealedSamples: line.audio.concealed,
          concealmentEvents: line.audio.concealments,
          jitterBufferDelay: line.audio.delay,
          jitterBufferEmittedCount: line.audio.emitted,
          audioLevel: line.audio.level,
        }),
      })
    }
  }

  if (!only) {
    for (const channel of stats.channels) {
      const { id, state } = context.channels.get(channel.key) ?? {}
      add(`D${channel.key}`, 'data-channel', {
        label: channel.label,
        protocol: channel.protocol,
        dataChannelIdentifier: id,
        state,
        messagesSent: channel.messagesSent,
        bytesSent: channel.bytesSent,
        messagesReceived: channel.messagesReceived,
        bytesReceived: channel.bytesReceived,
      })
    }
  }
  return report
}
