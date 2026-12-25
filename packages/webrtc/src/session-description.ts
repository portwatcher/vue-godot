export type GodotRTCSdpType = 'offer' | 'answer' | 'pranswer' | 'rollback'

export interface GodotRTCSessionDescriptionInit {
  type: GodotRTCSdpType
  sdp?: string
}

const TYPES: readonly string[] = ['offer', 'answer', 'pranswer', 'rollback']

export class GodotRTCSessionDescription {
  readonly type: GodotRTCSdpType
  readonly sdp: string

  constructor(init: GodotRTCSessionDescriptionInit) {
    if (!TYPES.includes(init?.type)) {
      throw new TypeError(
        `The type of a session description is one of ${TYPES.join(', ')}, not ${String(init?.type)}.`,
      )
    }
    this.type = init.type
    this.sdp = init.sdp ?? ''
  }

  toJSON(): { type: GodotRTCSdpType; sdp: string } {
    return { type: this.type, sdp: this.sdp }
  }

  get [Symbol.toStringTag](): string {
    return 'RTCSessionDescription'
  }
}
