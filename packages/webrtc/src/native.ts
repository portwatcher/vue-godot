/**
 * The messages to and from the native core, and what the package needs from its
 * surroundings. `native/core/src/protocol.rs` has the same types.
 */

import type {
  DeviceAudioOutput,
  DeviceVideoOutput,
  NativeCallable,
} from '@vue-godot/device'

export type MediaKind = 'audio' | 'video'
export type Direction = 'sendrecv' | 'sendonly' | 'recvonly' | 'inactive'

export interface NativeServer {
  urls: string[]
  username?: string
  credential?: string
}

export interface NativeMediaLine {
  /** Null for a line that no offer had before. */
  mid: string | null
  kind: MediaKind
  direction: Direction
  stream?: string
  track?: string
}

export interface NativeChannel {
  key: number
  label: string
  protocol: string
  ordered: boolean
  maxRetransmits?: number
  maxPacketLifeTime?: number
  negotiated?: number
}

export type NativeCommand =
  | {
      op: 'configure'
      servers: NativeServer[]
      relayOnly: boolean
      certificates?: string
    }
  | ({ op: 'openChannel' } & NativeChannel)
  | { op: 'closeChannel'; key: number }
  /** The offer that was created last is the local description now. */
  | { op: 'useOffer' }
  | { op: 'rollback' }
  | { op: 'gather' }

/** A command with an answer. The connection gives it an `id`. */
export type NativeRequest =
  | { op: 'createOffer'; media: NativeMediaLine[]; iceRestart: boolean }
  | { op: 'checkOffer'; sdp: string }
  | { op: 'acceptOffer'; sdp: string }
  | { op: 'acceptAnswer'; sdp: string }
  | { op: 'addCandidate'; candidate: string }
  | { op: 'stats' }

export interface NativeReplies {
  createOffer: { sdp: string; mids: string[] }
  checkOffer: null
  acceptOffer: { sdp: string }
  acceptAnswer: null
  addCandidate: null
  /** Null when the connection closes before the first numbers. */
  stats: NativeStats | null
}

export type IceState =
  | 'new'
  | 'checking'
  | 'connected'
  | 'completed'
  | 'disconnected'
  | 'failed'

export type NativeEvent =
  | {
      type: 'reply'
      id: number
      value?: unknown
      error?: { name: string; message: string }
    }
  | { type: 'gathering'; state: 'gathering' | 'complete' }
  | {
      type: 'candidate'
      candidate: string
      ufrag: string
      url: string | null
      relayProtocol: 'udp' | 'tcp' | 'tls' | null
    }
  | { type: 'candidateError'; url: string; code: number; text: string }
  | { type: 'ice'; state: IceState }
  /** DTLS is up: the other side is the one of the description. */
  | { type: 'secure' }
  /** The other side ended the connection. */
  | { type: 'closed' }
  /** The first packet of a media line. */
  | { type: 'media'; mid: string }
  /** The other side wants a whole picture. Only for video that goes out. */
  | { type: 'keyFrameWanted'; mid: string }
  /** A channel that the other side opened. */
  | {
      type: 'channel'
      key: number
      stream: number
      label: string
      protocol: string
      ordered: boolean
      maxRetransmits: number | null
      maxPacketLifeTime: number | null
    }
  | { type: 'channelOpen'; key: number; stream: number }
  | { type: 'channelSent'; key: number; bytes: number }
  | { type: 'channelClosed'; key: number }
  | { type: 'log'; text: string }
  /** An error inside the native part ended the connection. Requests get an error from now on. */
  | { type: 'broken' }

export interface NativeCandidateStats {
  address: string
  port: number
  type: 'host' | 'srflx' | 'prflx' | 'relay'
  priority: number
  url?: string | null
  relayProtocol?: string | null
}

export interface NativeMediaStats {
  mid: string
  bytes: number
  packets: number
  nacks: number
  plis: number
  firs: number
  /** Only for media that comes in, in units of the RTP clock. */
  jitter?: number
  roundTripTime?: number | null
  /** What became of the pictures. Null when nobody looks at them. */
  video?: {
    decoded: number
    keyFrames: number
    width: number
    height: number
    shown: number
    dropped: number
  } | null
  /** What became of the sound, in samples at 48 kHz. Null when nobody plays it. */
  audio?: {
    samples: number
    concealed: number
    concealments: number
    /** The seconds that all samples waited, together. */
    delay: number
    emitted: number
    level: number
  } | null
}

export interface NativeStats {
  /** How old the numbers are, in milliseconds. Null before the first ones. */
  age: number | null
  bytesSent: number
  bytesReceived: number
  pair: {
    local: string
    remote: string
    roundTripTime: number | null
    totalRoundTripTime: number
    responsesReceived: number
  } | null
  local: NativeCandidateStats[]
  remote: NativeCandidateStats[]
  inbound: NativeMediaStats[]
  outbound: NativeMediaStats[]
  channels: {
    key: number
    label: string
    protocol: string
    messagesSent: number
    bytesSent: number
    messagesReceived: number
    bytesReceived: number
  }[]
}

/** Where received pictures and sound go. The numbers are in milliseconds. */
export interface NativeScreen extends DeviceVideoOutput {
  /** The shortest wait for late packets. */
  setDelay(delay: number): void
}
export interface NativeSpeaker extends DeviceAudioOutput {
  setDelay(delay: number): void
}

export type NativeMessage = { key: number; data: string | Uint8Array<ArrayBuffer> }

/** One native connection. It has a thread of its own, and `take()` collects what it did. */
export interface NativeConnection {
  command(command: NativeCommand | (NativeRequest & { id: number })): void
  send(key: number, binary: boolean, data: Uint8Array): void
  take(): (NativeEvent | NativeMessage)[]
  /** Gives the media of a line to an output, also before its first packet. */
  show(mid: string, screen: NativeScreen): void
  play(mid: string, speaker: NativeSpeaker): void
  /** Takes the blocks of a microphone for a line: `(pcm16, sampleRate)`. */
  speak(mid: string): NativeCallable
  close(): void
}

export interface Frames {
  /** Calls the callback once more, in this frame, as a task of its own. */
  again(): void
  stop(): void
}

/** Godot, or a stand-in for it in the unit tests. */
export interface Host {
  open(): NativeConnection
  openScreen(): NativeScreen
  openSpeaker(): NativeSpeaker
  /** Calls `callback` once for each frame. */
  everyFrame(callback: () => void): Frames
  /** The certificate authorities as PEM text. */
  certificates(): string
}

let current: Host | null = null

export function setHost(host: Host): void {
  current = host
}

export function getHost(): Host {
  if (!current) {
    throw new Error(
      'RTCPeerConnection has no native part. Call installWebRTC() first, and check that the add-on vuegodot_webrtc is in the project.',
    )
  }
  return current
}
