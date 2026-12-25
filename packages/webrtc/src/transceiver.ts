import {
  GodotMediaStreamTrack,
  randomUUID,
  type GodotMediaStream,
} from '@vue-godot/browser'
import { invalidState, notSupported, warn } from './errors.js'
import type { DeviceSubscription } from '@vue-godot/device'
import {
  getHost,
  type Direction,
  type MediaKind,
  type NativeConnection,
  type NativeScreen,
  type NativeSpeaker,
} from './native.js'
import { makeDirection, receives, sends } from './sdp.js'
import type { GodotRTCStatsReport } from './stats.js'

export interface GodotRTCRtpTransceiverInit {
  direction?: Direction
  streams?: GodotMediaStream[]
}

/** What senders, receivers and transceivers need from their connection. */
export interface TransceiverOwner {
  /** The descriptions may have to change. */
  changed(): void
  /** A track or an output is another one now. */
  mediaChanged(): void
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
  /** The way of the sound from the track to the core. */
  private wire: { track: GodotMediaStreamTrack; mid: string; end: DeviceSubscription | null } | null = null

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
    this._setTrack(track)
    this.owner.mediaChanged()
  }

  /** @internal Sends the track on the line `mid`. Null stops it. */
  _send(native: NativeConnection | null, mid: string | null): void {
    const track = mid !== null && native ? this.current : null
    if (this.wire && this.wire.track === track && this.wire.mid === mid) return
    this.wire?.end?.disconnect()
    this.wire = null
    if (!track || !native || mid === null) return
    let end: DeviceSubscription | null = null
    try {
      end = track.connectAudio({ target: native.speak(mid) })
    } catch (error) {
      warn(`The track "${track.label}" cannot be sent: ${String(error)}`)
    }
    this.wire = { track, mid, end }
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

/** A texture or an AudioStream that shows or plays the track. */
interface Output {
  output: NativeScreen | NativeSpeaker
  attach(native: NativeConnection, mid: string): void
  /** The line that it has already. */
  mid: string | null
}

export class GodotRTCRtpReceiver {
  readonly track: GodotMediaStreamTrack
  /** Not available: the statistics have the transport. */
  readonly transport = null
  /**
   * How long to hold sound and picture at least, in milliseconds.
   * Null leaves it to the engine.
   */
  get jitterBufferTarget(): number | null {
    return this.target
  }
  set jitterBufferTarget(target: number | null) {
    if (target !== null && !(target >= 0 && target <= 4000)) {
      throw new RangeError('jitterBufferTarget must be between 0 and 4000 ms.')
    }
    this.target = target
    for (const { output } of this.outputs) output.setDelay(target ?? 0)
  }

  private target: number | null = null
  private readonly outputs = new Set<Output>()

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
      stop: () => {
        for (const { output } of [...this.outputs]) output.close()
      },
      ...(kind === 'video'
        ? {
            openVideo: () => {
              const output = getHost().openScreen()
              return this.add(output, (native, mid) => native.show(mid, output))
            },
          }
        : {
            openAudio: () => {
              const output = getHost().openSpeaker()
              return this.add(output, (native, mid) => native.play(mid, output))
            },
          }),
    })
    // Until the first packet.
    this.track._setMuted(true)
  }

  private add<T extends NativeScreen | NativeSpeaker>(
    output: T,
    attach: Output['attach'],
  ): T {
    const entry: Output = { output, attach, mid: null }
    this.outputs.add(entry)
    if (this.target !== null) output.setDelay(this.target)
    const close = output.close.bind(output)
    output.close = () => {
      this.outputs.delete(entry)
      close()
    }
    this.owner.mediaChanged()
    return output
  }

  /** @internal Gives the media of the line `mid` to the outputs of the track. */
  _receive(native: NativeConnection, mid: string): void {
    for (const entry of this.outputs) {
      if (entry.mid === mid) continue
      entry.mid = mid
      entry.attach(native, mid)
    }
  }

  /** @internal The connection is gone. Its last picture stays, as in browsers. */
  _leave(): void {
    this.outputs.clear()
    this.track.stop()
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
    this.isStopped = true
    this.receiver.track.stop()
    // At once, and not when the other side has agreed.
    this.owner.mediaChanged()
    this.owner.changed()
  }

  /** @internal The media of this line go to their outputs and come from the track, as far as they can now. */
  _connectMedia(native: NativeConnection | null): void {
    const mid = this.isStopped ? null : this._mid
    if (native && mid !== null) this.receiver._receive(native, mid)
    this.sender._send(native, sends(this._currentDirection) ? mid : null)
  }

  /** @internal The connection is gone. */
  _end(): void {
    this.isStopped = true
    this.receiver._leave()
  }

  get [Symbol.toStringTag](): string {
    return 'RTCRtpTransceiver'
  }
}
