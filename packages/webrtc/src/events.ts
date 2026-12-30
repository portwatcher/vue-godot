import { GodotEvent, GodotEventTarget } from '@vue-godot/browser'
import type { GodotMediaStream, GodotMediaStreamTrack } from '@vue-godot/browser'
import type { GodotRTCDataChannel } from './data-channel.js'
import type { GodotRTCIceCandidate } from './ice-candidate.js'
import type {
  GodotRTCRtpReceiver,
  GodotRTCRtpTransceiver,
} from './transceiver.js'

export type EventHandler<E extends GodotEvent = GodotEvent> =
  | ((event: E) => void)
  | null

type Listener<E extends GodotEvent> =
  | ((event: E) => void)
  | { handleEvent(event: E): void }

type AddOptions = Parameters<GodotEventTarget['addEventListener']>[2]

/** An event target that knows the class of each of its events. */
export abstract class TypedEventTarget<
  Events extends { [name: string]: GodotEvent },
> extends GodotEventTarget {
  override addEventListener<Name extends keyof Events & string>(
    type: Name,
    listener: Listener<Events[Name]> | null,
    options?: AddOptions,
  ): void {
    super.addEventListener(
      type,
      listener as Parameters<GodotEventTarget['addEventListener']>[1],
      options,
    )
  }

  override removeEventListener<Name extends keyof Events & string>(
    type: Name,
    listener: Listener<Events[Name]> | null,
    options?: AddOptions,
  ): void {
    super.removeEventListener(
      type,
      listener as Parameters<GodotEventTarget['removeEventListener']>[1],
      options,
    )
  }
}

export class GodotRTCPeerConnectionIceEvent extends GodotEvent {
  /** Null at the end of the search. */
  readonly candidate: GodotRTCIceCandidate | null
  readonly url: string | null

  constructor(
    type: string,
    init: { candidate?: GodotRTCIceCandidate | null; url?: string | null } = {},
  ) {
    super(type)
    this.candidate = init.candidate ?? null
    this.url = init.url ?? null
  }
}

/** A STUN or TURN server did not work. */
export class GodotRTCPeerConnectionIceErrorEvent extends GodotEvent {
  readonly address = null
  readonly port = null
  readonly url: string
  /** The code of the server, or 701 when it did not answer. */
  readonly errorCode: number
  readonly errorText: string

  constructor(
    type: string,
    init: { url?: string; errorCode: number; errorText?: string },
  ) {
    super(type)
    this.url = init.url ?? ''
    this.errorCode = init.errorCode
    this.errorText = init.errorText ?? ''
  }
}

export class GodotRTCDataChannelEvent extends GodotEvent {
  readonly channel: GodotRTCDataChannel

  constructor(type: string, init: { channel: GodotRTCDataChannel }) {
    super(type)
    this.channel = init.channel
  }
}

export interface GodotRTCTrackEventInit {
  receiver: GodotRTCRtpReceiver
  track: GodotMediaStreamTrack
  streams?: readonly GodotMediaStream[]
  transceiver: GodotRTCRtpTransceiver
}

export class GodotRTCTrackEvent extends GodotEvent {
  readonly receiver: GodotRTCRtpReceiver
  readonly track: GodotMediaStreamTrack
  readonly streams: readonly GodotMediaStream[]
  readonly transceiver: GodotRTCRtpTransceiver

  constructor(type: string, init: GodotRTCTrackEventInit) {
    super(type)
    this.receiver = init.receiver
    this.track = init.track
    this.streams = Object.freeze([...(init.streams ?? [])])
    this.transceiver = init.transceiver
  }
}
