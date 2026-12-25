/**
 * `RTCPeerConnection` with the rules of the W3C recommendation. The native core
 * does the network and writes the descriptions; which media lines there are and
 * when an event fires is decided here.
 */
import {
  createDOMException,
  fireEvent,
  GodotEvent,
  GodotMediaStream,
  GodotMediaStreamTrack,
  performance,
  setTimeout,
} from '@vue-godot/browser'
import {
  needsCertificates,
  readRelayOnly,
  readServers,
  type GodotRTCConfiguration,
} from './configuration.js'
import {
  GodotRTCDataChannel,
  readChannelOptions,
  type ChannelOwner,
  type GodotRTCDataChannelInit,
} from './data-channel.js'
import { invalidState, notSupported, warn } from './errors.js'
import {
  GodotRTCDataChannelEvent,
  GodotRTCPeerConnectionIceErrorEvent,
  GodotRTCPeerConnectionIceEvent,
  GodotRTCTrackEvent,
  TypedEventTarget,
  type EventHandler,
  type GodotRTCTrackEventInit,
} from './events.js'
import {
  GodotRTCIceCandidate,
  type GodotRTCIceCandidateInit,
} from './ice-candidate.js'
import {
  getHost,
  type Frames,
  type Direction,
  type IceState,
  type MediaKind,
  type NativeCommand,
  type NativeConnection,
  type NativeEvent,
  type NativeReplies,
  type NativeRequest,
} from './native.js'
import {
  addCandidates,
  makeDirection,
  readFragments,
  readMaxMessageSize,
  readSections,
  receives,
  reverse,
  sends,
  setDirections,
  setSources,
  type MediaSection,
} from './sdp.js'
import {
  GodotRTCSessionDescription,
  type GodotRTCSessionDescriptionInit,
} from './session-description.js'
import { makeReport, type GodotRTCStatsReport } from './stats.js'
import {
  checkSendable,
  GodotRTCRtpReceiver,
  GodotRTCRtpSender,
  GodotRTCRtpTransceiver,
  type GodotRTCRtpTransceiverInit,
  type TransceiverOwner,
} from './transceiver.js'

export type GodotRTCSignalingState =
  | 'stable'
  | 'have-local-offer'
  | 'have-remote-offer'
  | 'closed'
export type GodotRTCIceConnectionState = IceState | 'closed'
export type GodotRTCIceGatheringState = 'new' | 'gathering' | 'complete'
export type GodotRTCPeerConnectionState =
  | 'new'
  | 'connecting'
  | 'connected'
  | 'disconnected'
  | 'failed'
  | 'closed'

export interface GodotRTCOfferOptions {
  iceRestart?: boolean
  /** The way to ask for media before there were transceivers. */
  offerToReceiveAudio?: boolean
  offerToReceiveVideo?: boolean
}

interface CreatedOffer {
  sdp: string
  /** The lines that each transceiver gets with this offer. */
  mids: Map<GodotRTCRtpTransceiver, string>
}

interface Waiting {
  op: NativeRequest['op']
  resolve(value: unknown): void
  reject(error: Error): void
}

interface Description {
  type: 'offer' | 'answer'
  sdp: string
  sections: MediaSection[]
  /** Candidates that this side found after it wrote the description. */
  candidates: string[]
}

const describe = (type: 'offer' | 'answer', sdp: string): Description => ({
  type,
  sdp,
  sections: readSections(sdp),
  candidates: [],
})

function publish(description: Description | null): GodotRTCSessionDescription | null {
  return (
    description &&
    new GodotRTCSessionDescription({
      type: description.type,
      sdp: addCandidates(description.sdp, description.candidates),
    })
  )
}

const isMedia = (section: MediaSection): section is MediaSection & { kind: MediaKind } =>
  section.kind === 'audio' || section.kind === 'video'

export class GodotRTCPeerConnection extends TypedEventTarget<{
  connectionstatechange: GodotEvent
  datachannel: GodotRTCDataChannelEvent
  icecandidate: GodotRTCPeerConnectionIceEvent
  icecandidateerror: GodotRTCPeerConnectionIceErrorEvent
  iceconnectionstatechange: GodotEvent
  icegatheringstatechange: GodotEvent
  negotiationneeded: GodotEvent
  signalingstatechange: GodotEvent
  track: GodotRTCTrackEvent
}> {
  onconnectionstatechange: EventHandler = null
  ondatachannel: EventHandler<GodotRTCDataChannelEvent> = null
  onicecandidate: EventHandler<GodotRTCPeerConnectionIceEvent> = null
  onicecandidateerror: EventHandler<GodotRTCPeerConnectionIceErrorEvent> = null
  oniceconnectionstatechange: EventHandler = null
  onicegatheringstatechange: EventHandler = null
  onnegotiationneeded: EventHandler = null
  onsignalingstatechange: EventHandler = null
  ontrack: EventHandler<GodotRTCTrackEvent> = null

  readonly canTrickleIceCandidates = true

  private configuration: GodotRTCConfiguration
  private native: NativeConnection | null = null
  private frames: Frames | null = null
  private nextRequest = 1
  private readonly requests = new Map<number, Waiting>()
  private inbox: ReturnType<NativeConnection['take']> = []
  /** The next one in the inbox. */
  private position = 0
  /** Promises go on, and the next event comes after them. */
  private waiting = false

  private signaling: GodotRTCSignalingState = 'stable'
  private ice: GodotRTCIceConnectionState = 'new'
  private gathering: GodotRTCIceGatheringState = 'new'
  private connection: GodotRTCPeerConnectionState = 'new'
  private secure = false

  /** Descriptions wait for each other. */
  private queue: Promise<unknown> = Promise.resolve()
  private queued = 0
  private currentLocal: Description | null = null
  private pendingLocal: Description | null = null
  private currentRemote: Description | null = null
  private pendingRemote: Description | null = null
  private lastOffer: CreatedOffer | null = null
  private lastAnswer: string | null = null
  /** Candidates that came before the answer to their offer. */
  private early: string[] = []

  private transceivers: GodotRTCRtpTransceiver[] = []
  /** What an offer made, to take it away when the offer is taken back. */
  private associated: GodotRTCRtpTransceiver[] = []
  private createdByRemote: GodotRTCRtpTransceiver[] = []
  private readonly remoteStreams = new Map<string, GodotMediaStream>()

  private readonly channels = new Map<number, GodotRTCDataChannel>()
  private nextKey = 0
  private channelsOpened = 0
  private channelsClosed = 0
  /** Null until the first description with data channels. The later ones cannot change it. */
  private maxMessageSize: number | null = null

  private needsNegotiation = false
  private checkAgain = false
  private restart = false

  private readonly channelOwner: ChannelOwner
  private readonly transceiverOwner: TransceiverOwner = {
    changed: () => this.updateNegotiationNeeded(),
    mediaChanged: () => this.connectMedia(),
    getStats: (selector) => this.collectStats(selector),
  }

  constructor(configuration: GodotRTCConfiguration = {}) {
    super()
    readServers(configuration)
    readRelayOnly(configuration)
    this.configuration = { ...configuration }
    const maxMessageSize = () => this.maxMessageSize ?? 0
    this.channelOwner = {
      get maxMessageSize() {
        return maxMessageSize()
      },
      send: (key, binary, data) => this.open().send(key, binary, data),
      close: (key) => this.tell({ op: 'closeChannel', key }),
    }
  }

  // ---- The native part ----

  /** Starts it with the first need, so an unused connection costs nothing. */
  private open(): NativeConnection {
    this.checkOpen()
    if (!this.native) {
      const native = getHost().open()
      try {
        this.configure(native, this.configuration)
        this.frames = getHost().everyFrame(() => {
          if (!this.waiting) this.pump()
        })
      } catch (error) {
        // Without its settings it would show the address of this device to the other side.
        native.close()
        throw error
      }
      this.native = native
    }
    return this.native
  }

  private configure(native: NativeConnection, configuration: GodotRTCConfiguration): void {
    const servers = readServers(configuration)
    native.command({
      op: 'configure',
      servers,
      relayOnly: readRelayOnly(configuration),
      certificates: needsCertificates(servers)
        ? getHost().certificates()
        : undefined,
    })
  }

  private tell(command: NativeCommand): void {
    this.open().command(command)
  }

  private ask<Op extends NativeRequest['op']>(
    request: NativeRequest & { op: Op },
  ): Promise<NativeReplies[Op]> {
    const id = this.nextRequest++
    this.open().command({ ...request, id })
    return new Promise((resolve, reject) => {
      this.requests.set(id, {
        op: request.op,
        resolve: (value) => resolve(value as NativeReplies[Op]),
        reject,
      })
    })
  }

  /** Each event has a task of its own, as in a browser: code that waits for one goes on before the next one. */
  private pump(): void {
    // A handler can close the connection.
    if (!this.native) return
    if (this.position >= this.inbox.length) {
      this.inbox = this.native.take()
      this.position = 0
    }
    const event = this.inbox[this.position++]
    if (!event) return
    try {
      if ('type' in event) this.handle(event)
      else this.channels.get(event.key)?._receive(event.data)
    } finally {
      this.waiting = this.position < this.inbox.length
      if (this.waiting) {
        // Godot runs all jobs of promises between two of its own calls. This is one of them.
        void Promise.resolve().then(() => {
          this.waiting = false
          this.frames?.again()
        })
      }
    }
  }

  /** These come before the other ones that wait. */
  private insert(...events: NativeEvent[]): void {
    this.inbox.splice(this.position, 0, ...events)
  }

  private handle(event: NativeEvent): void {
    switch (event.type) {
      case 'reply': {
        const waiting = this.requests.get(event.id)
        this.requests.delete(event.id)
        if (event.error) {
          const { message, name } = event.error
          waiting?.reject(createDOMException(message, name))
        } else {
          waiting?.resolve(event.value)
        }
        break
      }
      case 'gathering':
        this.setGathering(event.state)
        break
      case 'candidate':
        this.foundCandidate(event)
        break
      case 'candidateError':
        fireEvent(
          this,
          new GodotRTCPeerConnectionIceErrorEvent('icecandidateerror', {
            url: event.url,
            errorCode: event.code,
            errorText: event.text,
          }),
        )
        break
      case 'ice':
        this.setIce(event.state)
        break
      case 'secure':
        this.secure = true
        this.updateConnectionState()
        break
      case 'media':
        this.findTransceiver(event.mid)?.receiver.track._setMuted(false)
        break
      case 'channel':
        this.receiveChannel(event)
        break
      case 'channelOpen':
        this.channelsOpened++
        this.channels.get(event.key)?._open(event.stream)
        break
      case 'channelSent':
        this.channels.get(event.key)?._sent(event.bytes)
        break
      case 'channelClosed': {
        const channel = this.channels.get(event.key)
        this.channels.delete(event.key)
        this.channelsClosed++
        channel?._close()
        break
      }
      case 'broken': {
        const message = 'An error inside the native part ended the connection.'
        warn(message)
        this.insert(
          ...[...this.requests.keys()].map((id) => ({
            type: 'reply' as const,
            id,
            error: { name: 'OperationError', message },
          })),
          ...[...this.channels.keys()].map((key) => ({ type: 'channelClosed' as const, key })),
          { type: 'ice', state: 'failed' },
        )
        break
      }
      case 'keyFrameWanted':
        // Nothing sends video yet.
        break
      case 'log':
        warn(event.text)
        break
      case 'closed':
        // The state of ICE comes with an event of its own.
        break
    }
  }

  // ---- States ----

  get signalingState(): GodotRTCSignalingState {
    return this.signaling
  }

  get iceConnectionState(): GodotRTCIceConnectionState {
    return this.ice
  }

  get iceGatheringState(): GodotRTCIceGatheringState {
    return this.gathering
  }

  get connectionState(): GodotRTCPeerConnectionState {
    return this.connection
  }

  private checkOpen(): void {
    if (this.signaling === 'closed') {
      throw invalidState('The RTCPeerConnection is closed.')
    }
  }

  private setSignaling(state: GodotRTCSignalingState): void {
    if (this.signaling === state || this.signaling === 'closed') return
    this.signaling = state
    fireEvent(this, new GodotEvent('signalingstatechange'))
  }

  private setIce(state: IceState): void {
    if (this.ice === state) return
    this.ice = state
    fireEvent(this, new GodotEvent('iceconnectionstatechange'))
    this.updateConnectionState()
  }

  private updateConnectionState(): void {
    const state = this.ice
    let connection: GodotRTCPeerConnectionState
    if (state === 'checking') connection = 'connecting'
    else if (state === 'connected' || state === 'completed') {
      connection = this.secure ? 'connected' : 'connecting'
    } else connection = state
    if (this.connection === connection || this.signaling === 'closed') return
    this.connection = connection
    fireEvent(this, new GodotEvent('connectionstatechange'))
  }

  private setGathering(state: 'gathering' | 'complete'): void {
    if (this.gathering !== state) {
      this.gathering = state
      fireEvent(this, new GodotEvent('icegatheringstatechange'))
    }
    if (state === 'complete') {
      fireEvent(this, new GodotRTCPeerConnectionIceEvent('icecandidate'))
    }
  }

  private foundCandidate(
    event: Extract<NativeEvent, { type: 'candidate' }>,
  ): void {
    const description = this.pendingLocal ?? this.currentLocal
    description?.candidates.push(event.candidate)
    const candidate = new GodotRTCIceCandidate(
      {
        candidate: event.candidate,
        // All lines share the transport of the first one.
        sdpMid: description?.sections[0]?.mid ?? null,
        sdpMLineIndex: 0,
        usernameFragment: event.ufrag,
      },
      event,
    )
    fireEvent(
      this,
      new GodotRTCPeerConnectionIceEvent('icecandidate', {
        candidate,
        url: event.url,
      }),
    )
  }

  // ---- Configuration ----

  getConfiguration(): GodotRTCConfiguration {
    return {
      iceServers: [],
      iceTransportPolicy: 'all',
      bundlePolicy: 'balanced',
      rtcpMuxPolicy: 'require',
      iceCandidatePoolSize: 0,
      ...this.configuration,
    }
  }

  /** New servers count from the next search, which `restartIce()` starts. */
  setConfiguration(configuration: GodotRTCConfiguration = {}): void {
    this.checkOpen()
    readServers(configuration)
    readRelayOnly(configuration)
    if (this.native) this.configure(this.native, configuration)
    this.configuration = { ...configuration }
  }

  // ---- Descriptions ----

  get localDescription(): GodotRTCSessionDescription | null {
    return publish(this.pendingLocal ?? this.currentLocal)
  }

  get currentLocalDescription(): GodotRTCSessionDescription | null {
    return publish(this.currentLocal)
  }

  get pendingLocalDescription(): GodotRTCSessionDescription | null {
    return publish(this.pendingLocal)
  }

  get remoteDescription(): GodotRTCSessionDescription | null {
    return publish(this.pendingRemote ?? this.currentRemote)
  }

  get currentRemoteDescription(): GodotRTCSessionDescription | null {
    return publish(this.currentRemote)
  }

  get pendingRemoteDescription(): GodotRTCSessionDescription | null {
    return publish(this.pendingRemote)
  }

  /** Runs one operation after the ones before it, as the specification asks. */
  private chain<T>(operation: () => Promise<T>): Promise<T> {
    if (this.signaling === 'closed') {
      return Promise.reject(invalidState('The RTCPeerConnection is closed.'))
    }
    this.queued++
    // The promises of a connection that closes in between stay open, as in a browser.
    const result = this.queue.then(() =>
      this.signaling === 'closed'
        ? new Promise<T>(() => undefined)
        : operation(),
    )
    const done = () => {
      this.queued--
      if (this.queued === 0 && this.checkAgain) {
        this.checkAgain = false
        this.updateNegotiationNeeded()
      }
    }
    this.queue = result.then(done, done)
    return result
  }

  createOffer(
    options: GodotRTCOfferOptions = {},
  ): Promise<GodotRTCSessionDescriptionInit> {
    return this.chain(async () => {
      if (options.offerToReceiveAudio) this.offerToReceive('audio')
      if (options.offerToReceiveVideo) this.offerToReceive('video')
      return { type: 'offer', sdp: await this.makeOffer(options.iceRestart) }
    })
  }

  private offerToReceive(kind: MediaKind): void {
    if (!this.transceivers.some((one) => one._kind === kind && !one.stopped)) {
      this.addTransceiver(kind, { direction: 'recvonly' })
    }
  }

  private async makeOffer(iceRestart = false): Promise<string> {
    if (this.signaling === 'have-remote-offer') {
      throw invalidState('There is an offer of the other side to answer.')
    }
    const lines = this.transceivers.filter((one) => one._mid || !one.stopped)
    const { sdp, mids } = await this.ask({
      op: 'createOffer',
      iceRestart: iceRestart || this.restart,
      media: lines.map((one) => ({
        mid: one._mid,
        kind: one._kind,
        direction: one._wanted,
        stream: one.sender._streams[0],
        track: one.sender._trackId,
      })),
    })
    const named = new Map(lines.map((one, index) => [one, mids[index] ?? '']))
    this.lastOffer = { sdp: this.nameSources(sdp, named), mids: named }
    return this.lastOffer.sdp
  }

  private nameSources(
    sdp: string,
    mids: ReadonlyMap<GodotRTCRtpTransceiver, string | null>,
  ): string {
    const sources = [...mids].map(
      ([{ sender }, mid]) =>
        [mid ?? '', { streams: sender._streams, track: sender._trackId }] as const,
    )
    return setSources(sdp, new Map(sources))
  }

  /** Gives the received media to their outputs and the microphone to its line, as far as the lines are known. */
  private connectMedia(): void {
    for (const transceiver of this.transceivers) {
      transceiver._connectMedia(this.native)
    }
  }

  createAnswer(): Promise<GodotRTCSessionDescriptionInit> {
    return this.chain(async () => ({
      type: 'answer',
      sdp: await this.makeAnswer(),
    }))
  }

  private async makeAnswer(): Promise<string> {
    const offer = this.pendingRemote
    if (this.signaling !== 'have-remote-offer' || !offer) {
      throw invalidState('There is no offer to answer.')
    }
    // The core answers each line with its opposite, so it gets the offer that leads to the wanted answer.
    const directions = new Map<string, Direction>()
    for (const { mid, direction } of offer.sections.filter(isMedia)) {
      const wanted = this.findTransceiver(mid)?._wanted ?? 'inactive'
      directions.set(
        mid,
        makeDirection(
          sends(direction) && receives(wanted),
          receives(direction) && sends(wanted),
        ),
      )
    }
    const { sdp } = await this.ask({
      op: 'acceptOffer',
      sdp: setDirections(offer.sdp, directions),
    })
    this.lastAnswer = this.nameSources(
      sdp,
      new Map(this.transceivers.map((one) => [one, one._mid])),
    )
    this.maxMessageSize ??= readMaxMessageSize(offer.sdp)
    this.releaseCandidates()
    return this.lastAnswer
  }

  setLocalDescription(
    description?: Partial<GodotRTCSessionDescriptionInit>,
  ): Promise<void> {
    return this.chain(async () => {
      const answering = this.signaling === 'have-remote-offer'
      const type = description?.type ?? (answering ? 'answer' : 'offer')
      const sdp = description?.sdp ?? ''
      switch (type) {
        case 'offer':
          if (answering) {
            throw invalidState('There is an offer of the other side to answer.')
          }
          return this.applyLocalOffer(sdp)
        case 'answer':
          if (!answering) throw invalidState('There is no offer to answer.')
          return this.applyLocalAnswer(sdp)
        case 'rollback':
          return this.rollback()
        default:
          throw notSupported(`A local description cannot be a ${type}.`)
      }
    })
  }

  private checkUnchanged(sdp: string, created: string): void {
    if (sdp !== '' && sdp !== created) {
      throw createDOMException(
        'The description is not the last one that this connection made. A changed one cannot be used.',
        'InvalidModificationError',
      )
    }
  }

  private async applyLocalOffer(sdp: string): Promise<void> {
    if (!this.lastOffer) await this.makeOffer()
    const offer = this.lastOffer
    if (!offer) throw invalidState('There is no offer.')
    this.checkUnchanged(sdp, offer.sdp)
    for (const [transceiver, mid] of offer.mids) {
      if (transceiver._mid === null) this.associated.push(transceiver)
      transceiver._mid = mid
    }
    this.lastOffer = null
    this.connectMedia()
    this.pendingLocal = describe('offer', offer.sdp)
    this.setSignaling('have-local-offer')
    this.tell({ op: 'useOffer' })
    this.tell({ op: 'gather' })
  }

  private async applyLocalAnswer(sdp: string): Promise<void> {
    if (this.lastAnswer === null || (sdp !== '' && sdp !== this.lastAnswer)) {
      if (sdp !== '') this.checkUnchanged(sdp, this.lastAnswer ?? '')
      await this.makeAnswer()
    }
    const answer = describe('answer', this.lastAnswer ?? '')
    for (const section of answer.sections) {
      this.findTransceiver(section.mid)?._setCurrentDirection(
        section.rejected ? 'inactive' : section.direction,
      )
    }
    this.currentLocal = answer
    this.currentRemote = this.pendingRemote
    this.settle()
    this.tell({ op: 'gather' })
  }

  /** The end of an offer and its answer. */
  private settle(): void {
    this.pendingLocal = null
    this.pendingRemote = null
    this.lastOffer = null
    this.lastAnswer = null
    this.associated = []
    this.createdByRemote = []
    this.connectMedia()
    this.setSignaling('stable')
    this.needsNegotiation = false
    this.updateNegotiationNeeded()
  }

  setRemoteDescription(
    description: GodotRTCSessionDescriptionInit,
  ): Promise<void> {
    return this.chain(async () => {
      const { type, sdp = '' } = new GodotRTCSessionDescription(description)
      switch (type) {
        case 'offer':
          return this.applyRemoteOffer(sdp)
        case 'answer':
          return this.applyRemoteAnswer(sdp)
        case 'rollback':
          return this.rollback()
        default:
          throw notSupported('A provisional answer is not supported.')
      }
    })
  }

  private async applyRemoteOffer(sdp: string): Promise<void> {
    await this.ask({ op: 'checkOffer', sdp })
    // Both sides made an offer at the same time: this one gives way.
    if (this.signaling === 'have-local-offer') await this.rollback()
    this.checkOpen()
    const offer = describe('offer', sdp)
    this.lastOffer = null
    this.lastAnswer = null
    this.pendingRemote = offer
    for (const section of offer.sections.filter(isMedia)) {
      if (!this.findTransceiver(section.mid)) this.associate(section)
    }
    this.connectMedia()
    this.setSignaling('have-remote-offer')
    this.announceTracks(offer.sections)
  }

  /** Gives a line of the other side one of the transceivers of `addTrack()`, or a new one. */
  private associate(section: MediaSection & { kind: MediaKind }): void {
    let transceiver = receives(section.direction)
      ? this.transceivers.find(
          (one) =>
            one._mid === null &&
            one._kind === section.kind &&
            one._addedByTrack &&
            !one.stopped,
        )
      : undefined
    if (transceiver) {
      this.associated.push(transceiver)
    } else {
      transceiver = new GodotRTCRtpTransceiver(
        this.transceiverOwner,
        section.kind,
        'recvonly',
        new GodotRTCRtpSender(this.transceiverOwner, section.kind, null, []),
        false,
        section.track,
      )
      this.transceivers.push(transceiver)
      this.createdByRemote.push(transceiver)
    }
    transceiver._mid = section.mid
  }

  private async applyRemoteAnswer(sdp: string): Promise<void> {
    const offer = this.pendingLocal
    if (this.signaling !== 'have-local-offer' || !offer) {
      throw invalidState('There is no offer that this could be the answer to.')
    }
    await this.ask({ op: 'acceptAnswer', sdp })
    this.checkOpen()
    const answer = describe('answer', sdp)
    this.maxMessageSize ??= readMaxMessageSize(sdp)
    for (const section of answer.sections) {
      this.findTransceiver(section.mid)?._setCurrentDirection(
        section.rejected ? 'inactive' : reverse(section.direction),
      )
    }
    this.currentLocal = offer
    this.currentRemote = answer
    this.restart = false
    this.releaseCandidates()
    this.settle()
    this.announceTracks(answer.sections)
  }

  /** Tells the app which tracks the other side sends now, and which ones no more. */
  private announceTracks(sections: readonly MediaSection[]): void {
    const announced: GodotRTCTrackEventInit[] = []
    const changes: (() => void)[] = []
    for (const section of sections) {
      const transceiver = this.findTransceiver(section.mid)
      if (!transceiver) continue
      const { receiver } = transceiver
      const { track } = receiver
      const sending = sends(section.direction) && !section.rejected
      const streams = sending ? section.streams.map((id) => this.findStream(id)) : []
      const before = transceiver._remoteStreams
      transceiver._remoteStreams = streams
      for (const stream of before) {
        if (!streams.includes(stream)) {
          changes.push(() => stream._changeTrack('removetrack', track))
        }
      }
      for (const stream of streams) {
        if (before.includes(stream)) continue
        // The first event of a new stream is `track`. A stream that the app knows tells of the change itself.
        if (stream.getTracks().length === 0) stream.addTrack(track)
        else changes.push(() => stream._changeTrack('addtrack', track))
      }
      if (sending && !transceiver._announced) {
        announced.push({ receiver, track, streams, transceiver })
      }
      if (!sending && transceiver._announced) {
        changes.push(() => track._setMuted(true))
      }
      transceiver._announced = sending
    }
    for (const change of changes) change()
    for (const init of announced) {
      fireEvent(this, new GodotRTCTrackEvent('track', init))
    }
  }

  private findStream(id: string): GodotMediaStream {
    let stream = this.remoteStreams.get(id)
    if (!stream) {
      stream = new GodotMediaStream({ id, getTracks: () => [] })
      this.remoteStreams.set(id, stream)
    }
    return stream
  }

  private async rollback(): Promise<void> {
    if (this.signaling === 'stable') {
      throw invalidState('There is no offer to take back.')
    }
    if (this.signaling === 'have-local-offer') this.tell({ op: 'rollback' })
    else {
      // What the offer announced ends.
      this.announceTracks(
        (this.pendingRemote?.sections ?? []).map((section) => {
          const known = this.currentRemote?.sections.find(
            ({ mid }) => mid === section.mid,
          )
          return known ?? { ...section, direction: 'inactive' }
        }),
      )
    }
    for (const transceiver of this.associated) transceiver._mid = null
    this.transceivers = this.transceivers.filter(
      (one) => !this.createdByRemote.includes(one),
    )
    this.early = []
    this.settle()
  }

  private findTransceiver(mid: string): GodotRTCRtpTransceiver | undefined {
    return this.transceivers.find((one) => one._mid === mid)
  }

  // ---- Candidates ----

  async addIceCandidate(
    init?: GodotRTCIceCandidateInit | GodotRTCIceCandidate | null,
  ): Promise<void> {
    // The end of the candidates needs no work: more can always follow.
    const ended = !init?.candidate
    const candidate = ended ? null : new GodotRTCIceCandidate(init)
    const { added } = await this.chain(async () => {
      const remote = this.pendingRemote ?? this.currentRemote
      if (!remote) {
        throw invalidState('There is no description of the other side yet.')
      }
      if (!candidate) return {}
      const fragment = candidate.usernameFragment
      if (fragment !== null && !readFragments(remote.sdp).includes(fragment)) {
        throw createDOMException(
          'The candidate belongs to another description of the other side.',
          'OperationError',
        )
      }
      // The core knows an offer only from its answer on.
      if (this.signaling === 'have-remote-offer' && this.lastAnswer === null) {
        this.early.push(candidate.candidate)
        return {}
      }
      // The next candidate does not wait for the answer, which takes a frame.
      return {
        added: this.ask({ op: 'addCandidate', candidate: candidate.candidate }),
      }
    })
    await added
  }

  private releaseCandidates(): void {
    for (const candidate of this.early.splice(0)) {
      this.ask({ op: 'addCandidate', candidate }).catch((error: unknown) =>
        warn(String(error)),
      )
    }
  }

  /** The next offer looks for a new way to the other side. */
  restartIce(): void {
    this.restart = true
    this.updateNegotiationNeeded()
  }

  // ---- Media ----

  addTransceiver(
    trackOrKind: GodotMediaStreamTrack | MediaKind,
    init: GodotRTCRtpTransceiverInit = {},
  ): GodotRTCRtpTransceiver {
    this.checkOpen()
    const track = typeof trackOrKind === 'string' ? null : trackOrKind
    const kind = track?.kind ?? (trackOrKind as MediaKind)
    if (kind !== 'audio' && kind !== 'video') {
      throw new TypeError(`A transceiver is for audio or video, not ${String(kind)}.`)
    }
    if (track) checkSendable(track)
    return this.makeTransceiver(
      kind,
      init.direction ?? 'sendrecv',
      track,
      init.streams ?? [],
      false,
    )
  }

  private makeTransceiver(
    kind: MediaKind,
    direction: Direction,
    track: GodotMediaStreamTrack | null,
    streams: readonly GodotMediaStream[],
    byTrack: boolean,
  ): GodotRTCRtpTransceiver {
    const owner = this.transceiverOwner
    const sender = new GodotRTCRtpSender(owner, kind, track, streams)
    const transceiver = new GodotRTCRtpTransceiver(
      owner,
      kind,
      direction,
      sender,
      byTrack,
    )
    this.transceivers.push(transceiver)
    this.updateNegotiationNeeded()
    return transceiver
  }

  addTrack(
    track: GodotMediaStreamTrack,
    ...streams: GodotMediaStream[]
  ): GodotRTCRtpSender {
    this.checkOpen()
    checkSendable(track)
    if (this.getSenders().some((sender) => sender.track === track)) {
      throw createDOMException(
        'The connection already sends this track.',
        'InvalidAccessError',
      )
    }
    const free = this.transceivers.find(
      (one) =>
        one._kind === track.kind &&
        one.sender.track === null &&
        !one.stopped &&
        !one._hasSent,
    )
    if (!free) {
      return this.makeTransceiver(track.kind, 'sendrecv', track, streams, true)
        .sender
    }
    free.sender._setTrack(track)
    this.connectMedia()
    free.sender._streams = streams.map((stream) => stream.id)
    free._setSending(true)
    this.updateNegotiationNeeded()
    return free.sender
  }

  removeTrack(sender: GodotRTCRtpSender): void {
    this.checkOpen()
    const transceiver = this.transceivers.find((one) => one.sender === sender)
    if (!transceiver) {
      throw createDOMException(
        'The sender belongs to another connection.',
        'InvalidAccessError',
      )
    }
    if (sender.track === null) return
    sender._setTrack(null)
    this.connectMedia()
    transceiver._setSending(false)
    this.updateNegotiationNeeded()
  }

  getTransceivers(): GodotRTCRtpTransceiver[] {
    return this.transceivers.filter((one) => !one.stopped)
  }

  getSenders(): GodotRTCRtpSender[] {
    return this.getTransceivers().map((one) => one.sender)
  }

  getReceivers(): GodotRTCRtpReceiver[] {
    return this.getTransceivers().map((one) => one.receiver)
  }

  // ---- Data channels ----

  createDataChannel(
    label: string,
    init: GodotRTCDataChannelInit = {},
  ): GodotRTCDataChannel {
    this.checkOpen()
    const options = readChannelOptions(label, init)
    const { id } = options
    if (id !== undefined && this.isTaken(id)) {
      throw createDOMException(`Another channel has the id ${id}.`, 'OperationError')
    }
    const key = this.nextKey
    this.nextKey += 2
    const channel = new GodotRTCDataChannel(this.channelOwner, key, options)
    this.tell({
      op: 'openChannel',
      key,
      label: options.label,
      protocol: options.protocol,
      ordered: channel.ordered,
      maxRetransmits: options.maxRetransmits,
      maxPacketLifeTime: options.maxPacketLifeTime,
      negotiated: id,
    })
    this.channels.set(key, channel)
    this.updateNegotiationNeeded()
    return channel
  }

  /** Whether another channel has the number, or gets it now. */
  private isTaken(id: number): boolean {
    const channels = [...this.channels.values()]
    const isUsed = (stream: number) => channels.some((one) => one._uses(stream))
    if (isUsed(id)) return true
    let next = this.firstStream()
    if (next === null) return false
    // The native part gives its first free number to each ordinary channel. The event with the number comes later.
    for (const channel of channels) {
      if (channel.id !== null) continue
      while (isUsed(next)) next += 2
      if (next === id) return true
      next += 2
    }
    return false
  }

  /**
   * The first number for the channels of this side: 0 for the side that starts DTLS (RFC 8832). Null as long as there is
   * no connection for channels.
   */
  private firstStream(): 0 | 1 | null {
    if (!this.secure || !this.hasChannelLine()) return null
    const isAnswerer = this.currentLocal?.type === 'answer'
    const answer = isAnswerer ? this.currentLocal : this.currentRemote
    const isActive = /^a=setup:active/m.test(answer?.sdp ?? '')
    return isActive === isAnswerer ? 0 : 1
  }

  /** Whether both sides take data channels. */
  private hasChannelLine(): boolean {
    return [this.currentLocal, this.currentRemote].every((description) =>
      description?.sections.some(({ kind, rejected }) => kind === 'application' && !rejected),
    )
  }

  private receiveChannel(
    event: Extract<NativeEvent, { type: 'channel' }>,
  ): void {
    const { key, stream } = event
    const channel = new GodotRTCDataChannel(this.channelOwner, key, {
      label: event.label,
      ordered: event.ordered,
      maxPacketLifeTime: event.maxPacketLifeTime ?? undefined,
      maxRetransmits: event.maxRetransmits ?? undefined,
      protocol: event.protocol,
    })
    this.channels.set(key, channel)
    channel._start(stream)
    this.insert({ type: 'channelOpen', key, stream })
    fireEvent(this, new GodotRTCDataChannelEvent('datachannel', { channel }))
  }

  // ---- negotiationneeded ----

  private updateNegotiationNeeded(): void {
    if (this.signaling === 'closed') return
    if (this.queued > 0) {
      this.checkAgain = true
      return
    }
    // The end of the negotiation checks again.
    if (this.signaling !== 'stable') return
    if (!this.wantsNegotiation()) {
      this.needsNegotiation = false
      return
    }
    if (this.needsNegotiation) return
    this.needsNegotiation = true
    // In a later task, so that several changes make one event.
    setTimeout(() => {
      if (this.signaling !== 'stable' || !this.needsNegotiation) return
      if (this.queued > 0) {
        this.needsNegotiation = false
        this.checkAgain = true
        return
      }
      fireEvent(this, new GodotEvent('negotiationneeded'))
    })
  }

  private wantsNegotiation(): boolean {
    if (this.restart) return true
    const local = this.currentLocal
    const remote = this.currentRemote
    if (this.channels.size > 0 && !this.hasChannelLine()) return true
    return this.transceivers.some((transceiver) => {
      if (transceiver._mid === null) return !transceiver.stopped
      const line = local?.sections.find(({ mid }) => mid === transceiver._mid)
      const other = remote?.sections.find(({ mid }) => mid === transceiver._mid)
      if (!line || !other) return true
      const wanted = transceiver._wanted
      if (line.rejected || other.rejected) return false
      if (local?.type === 'offer') {
        return line.direction !== wanted && reverse(other.direction) !== wanted
      }
      const possible = makeDirection(
        sends(wanted) && receives(other.direction),
        receives(wanted) && sends(other.direction),
      )
      return line.direction !== possible
    })
  }

  // ---- Statistics ----

  getStats(
    selector: GodotMediaStreamTrack | null = null,
  ): Promise<GodotRTCStatsReport> {
    if (!selector) return this.collectStats(null)
    const owner =
      this.getSenders().find(({ track }) => track === selector) ??
      this.getReceivers().find(({ track }) => track === selector)
    if (!owner) {
      return Promise.reject(
        createDOMException(
          'The track does not belong to this connection.',
          'InvalidAccessError',
        ),
      )
    }
    return this.collectStats(owner)
  }

  private async collectStats(
    owner: GodotRTCRtpSender | GodotRTCRtpReceiver | null,
  ): Promise<GodotRTCStatsReport> {
    const stats =
      this.signaling === 'closed'
        ? null
        : await this.ask({ op: 'stats' })
    const transceiver = this.transceivers.find(
      (one) => one.sender === owner || one.receiver === owner,
    )
    return makeReport(
      stats ?? {
        age: null,
        bytesSent: 0,
        bytesReceived: 0,
        pair: null,
        local: [],
        remote: [],
        inbound: [],
        outbound: [],
        channels: [],
      },
      {
        now: performance.timeOrigin + performance.now(),
        kinds: new Map(
          this.transceivers.map((one) => [
            one._mid ?? '',
            { kind: one._kind, track: one.receiver.track.id },
          ]),
        ),
        channels: new Map(
          [...this.channels].map(([key, { id, readyState }]) => [
            key,
            { id, state: readyState },
          ]),
        ),
        channelsOpened: this.channelsOpened,
        channelsClosed: this.channelsClosed,
        iceState: this.ice,
        dtlsState: this.secure ? 'connected' : 'new',
        only: owner
          ? {
              mid: transceiver?._mid ?? null,
              side: owner instanceof GodotRTCRtpReceiver ? 'inbound' : 'outbound',
            }
          : undefined,
      },
    )
  }

  // ---- The end ----

  /** Tells the other side, and frees the sockets and the thread. There is no event for the states. */
  close(): void {
    if (this.signaling === 'closed') return
    this.signaling = 'closed'
    this.ice = 'closed'
    this.connection = 'closed'
    this.frames?.stop()
    this.frames = null
    for (const transceiver of this.transceivers) {
      transceiver._end()
      transceiver._connectMedia(null)
    }
    // Last, because a microphone gives its sound from another thread.
    this.native?.close()
    this.native = null
    // The other promises of a closed connection stay open, as in a browser.
    for (const { op, resolve } of this.requests.values()) if (op === 'stats') resolve(null)
    this.requests.clear()
    this.inbox = []
    const channels = [...this.channels.values()]
    this.channels.clear()
    for (const channel of channels) channel._end()
    setTimeout(() => {
      for (const channel of channels) fireEvent(channel, new GodotEvent('close'))
    })
  }

  get [Symbol.toStringTag](): string {
    return 'RTCPeerConnection'
  }
}
