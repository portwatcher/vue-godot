import {
  GodotMediaStreamTrack,
  randomUUID,
  type GodotMediaStream,
} from '@vue-godot/browser'
import { invalidState, notSupported } from './errors.js'
import type { Direction, MediaKind } from './native.js'
import { makeDirection, receives, sends } from './sdp.js'
import type { GodotRTCStatsReport } from './stats.js'

export interface GodotRTCRtpTransceiverInit {
  direction?: Direction
  streams?: GodotMediaStream[]
}

/** What senders, receivers and transceivers need from their connection. */
export interface TransceiverOwner {
  changed(): void
  getStats(selector: GodotRTCRtpSender | GodotRTCRtpReceiver): Promise<GodotRTCStatsReport>
}

export function checkSendable(track: GodotMediaStreamTrack): void {
  if (track.kind === 'video') {
    throw notSupported('Sending video is not supported. Receiving it is.')
  }
}

export class GodotRTCRtpSender {
  /** Not available: the statistics have the transport. */
  readonly transport = null
  readonly dtmf = null

  /** @internal */
  _streams: string[]
  /** @internal The id in the descriptions. It stays when the track changes. */
  readonly _trackId: string

  private current: GodotMediaStreamTrack | null

  /** @internal */
  constructor(
    private readonly owner: TransceiverOwner,
    /** @internal */
    readonly _kind: MediaKind,
    track: GodotMediaStreamTrack | null,
    streams: readonly GodotMediaStream[],
  ) {
    this.current = track
    this._trackId = track?.id ?? randomUUID()
    this._streams = streams.map((stream) => stream.id)
  }

  get track(): GodotMediaStreamTrack | null {
    return this.current
  }

  /** Needs no new offer. */
  async replaceTrack(track: GodotMediaStreamTrack | null): Promise<void> {
    if (track) {
      if (track.kind !== this._kind) {
        throw new TypeError(`This sender takes ${this._kind}, not ${track.kind}.`)
      }
      checkSendable(track)
    }
    this.current = track
  }

  setStreams(...streams: GodotMediaStream[]): void {
    this._streams = streams.map((stream) => stream.id)
    this.owner.changed()
  }

  /** @internal `addTrack()` uses a sender again that `removeTrack()` left empty. */
  _setTrack(track: GodotMediaStreamTrack | null): void {
    this.current = track
  }

  getStats(): Promise<GodotRTCStatsReport> {
    return this.owner.getStats(this)
  }

  get [Symbol.toStringTag](): string {
    return 'RTCRtpSender'
  }
}

export class GodotRTCRtpReceiver {
  readonly track: GodotMediaStreamTrack
  /** Not available: the statistics have the transport. */
  readonly transport = null
  /**
   * How long to hold sound and picture for even playback, in milliseconds.
   * Null leaves it to the engine.
   */
  jitterBufferTarget: number | null = null

  /** @internal */
  constructor(
    private readonly owner: TransceiverOwner,
    kind: MediaKind,
    id: string | null,
  ) {
    this.track = new GodotMediaStreamTrack({
      id: id ?? randomUUID(),
      kind,
      label: `remote ${kind}`,
      stop: () => undefined,
    })
    // Until the first packet.
    this.track._setMuted(true)
  }

  /** The older name of `jitterBufferTarget` in Chrome, in seconds. */
  get playoutDelayHint(): number | null {
    return this.jitterBufferTarget === null
      ? null
      : this.jitterBufferTarget / 1000
  }
  set playoutDelayHint(seconds: number | null) {
    this.jitterBufferTarget = seconds === null ? null : seconds * 1000
  }

  getStats(): Promise<GodotRTCStatsReport> {
    return this.owner.getStats(this)
  }

  get [Symbol.toStringTag](): string {
    return 'RTCRtpReceiver'
  }
}

/** One media line: a sender and a receiver. */
export class GodotRTCRtpTransceiver {
  readonly sender: GodotRTCRtpSender
  readonly receiver: GodotRTCRtpReceiver

  /** @internal */
  _mid: string | null = null
  /** @internal */
  _currentDirection: Direction | null = null
  /** @internal The streams that the other side named, for the events of their tracks. */
  _remoteStreams: GodotMediaStream[] = []
  /** @internal The app knows about the track of the receiver. */
  _announced = false
  /** @internal `removeTrack()` and `addTrack()` can use only such a transceiver again. */
  _hasSent = false

  private wanted: Direction
  private isStopped = false

  /** @internal */
  constructor(
    private readonly owner: TransceiverOwner,
    /** @internal */
    readonly _kind: MediaKind,
    direction: Direction,
    sender: GodotRTCRtpSender,
    /** @internal `addTrack()` made it, so an offer of the other side may use it. */
    readonly _addedByTrack: boolean,
    remoteTrackId: string | null = null,
  ) {
    this.wanted = direction
    this.sender = sender
    this.receiver = new GodotRTCRtpReceiver(owner, _kind, remoteTrackId)
  }

  get mid(): string | null {
    return this._mid
  }

  get currentDirection(): Direction | 'stopped' | null {
    return this.isStopped ? 'stopped' : this._currentDirection
  }

  get direction(): Direction | 'stopped' {
    return this.isStopped ? 'stopped' : this.wanted
  }
  set direction(direction: Direction | 'stopped') {
    if (this.isStopped) throw invalidState('The transceiver is stopped.')
    if (direction === 'stopped') {
      throw new TypeError('Use stop() to stop a transceiver.')
    }
    if (direction === this.wanted) return
    this.wanted = direction
    this.owner.changed()
  }

  /** @internal What the next description asks for. A stopped line stays, without media. */
  get _wanted(): Direction {
    return this.isStopped ? 'inactive' : this.wanted
  }

  /** @internal Changes only the sending part. */
  _setSending(sending: boolean): void {
    this.wanted = makeDirection(sending, receives(this.wanted))
  }

  /** @internal */
  _setCurrentDirection(direction: Direction): void {
    this._currentDirection = direction
    this._hasSent ||= sends(direction)
  }

  get stopped(): boolean {
    return this.isStopped
  }

  stop(): void {
    if (this.isStopped) return
    this._end()
    this.owner.changed()
  }

  /** @internal */
  _end(): void {
    this.isStopped = true
    this.receiver.track.stop()
  }

  get [Symbol.toStringTag](): string {
    return 'RTCRtpTransceiver'
  }
}
