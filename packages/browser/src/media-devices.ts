import {
  createDeviceCapabilityError,
  deviceCapabilities,
  isDeviceCapabilityError,
  isDeviceConstraintError,
  requireCapability,
  type DeviceAudioOutput,
  type DeviceMediaConstraints,
  type DeviceMediaDevice,
  type DeviceMediaStream,
  type DeviceMediaTrack,
  type DeviceMediaTrackSettings,
  type DeviceSubscription,
  type DeviceVideoOutput,
  type MediaDevicesAdapter,
  type MicrophoneOutput,
} from '@vue-godot/device'
import { queryDevicePermission } from '@vue-godot/device/permissions'
import { randomUUID } from './crypto.js'
import { GodotDOMException } from './dom-exception.js'
import { fireEvent, GodotEvent, GodotEventTarget } from './event-target.js'

export type GodotMediaStreamConstraints = DeviceMediaConstraints
export type GodotMediaStreamTrackKind = 'audio' | 'video'
export type GodotMediaStreamTrackState = 'live' | 'ended'
export type GodotMediaDevicesErrorName =
  | 'NotAllowedError'
  | 'NotFoundError'
  | 'NotReadableError'
  | 'NotSupportedError'

export class GodotMediaDevicesError extends Error {
  readonly cause?: unknown

  constructor(
    name: GodotMediaDevicesErrorName,
    message: string,
    options: { cause?: unknown } = {},
  ) {
    super(message)
    this.name = name
    this.cause = options.cause
    Object.setPrototypeOf(this, GodotMediaDevicesError.prototype)
  }
}

/** No device fits a constraint that has to be fulfilled, such as `deviceId: { exact }`. */
export class GodotOverconstrainedError extends GodotDOMException {
  readonly constraint: string

  constructor(constraint: string, message = '') {
    super(message, 'OverconstrainedError')
    this.constraint = String(constraint)
  }
}

/** A track ends without `stop()` when the user leaves the app or a call takes the microphone. */
export class GodotMediaStreamTrack extends GodotEventTarget {
  readonly id: string
  readonly kind: GodotMediaStreamTrackKind
  readonly label: string

  readyState: GodotMediaStreamTrackState = 'live'
  onended: ((event: GodotEvent) => void) | null = null
  onmute: ((event: GodotEvent) => void) | null = null
  onunmute: ((event: GodotEvent) => void) | null = null

  private readonly source: DeviceMediaTrack
  private isEnabled = true
  private isMuted = false

  constructor(track: DeviceMediaTrack) {
    super()
    this.source = track
    this.id = track.id
    this.kind = track.kind
    this.label = track.label ?? ''
    track.subscribeEnded?.(() => {
      if (this.readyState === 'ended') return
      this.readyState = 'ended'
      fireEvent(this, new GodotEvent('ended'))
    })
  }

  /** The source gives nothing now, e.g. the other side of a call sends no sound. */
  get muted(): boolean {
    return this.isMuted
  }

  /** @internal For the source of the track. */
  _setMuted(muted: boolean): void {
    if (this.isMuted === muted || this.readyState === 'ended') return
    this.isMuted = muted
    fireEvent(this, new GodotEvent(muted ? 'mute' : 'unmute'))
  }

  get enabled(): boolean {
    return this.isEnabled
  }

  /** `false` gives silence; the microphone stays open. */
  set enabled(enabled: boolean) {
    this.isEnabled = Boolean(enabled)
    this.source.setEnabled?.(this.isEnabled)
  }

  getSettings(): DeviceMediaTrackSettings {
    return this.source.getSettings?.() ?? {}
  }

  /**
   * Not in browsers: hand the sound to a Godot object (`target`), to JavaScript
   * in blocks (`onBlock`), or only its level (`onLevel`).
   */
  connectAudio(output: MicrophoneOutput): DeviceSubscription {
    if (!this.source.connectAudio) {
      throw new TypeError('This track does not give its sound to the app.')
    }
    return this.source.connectAudio(output)
  }

  /**
   * Not in browsers: the pictures as a texture of Godot. `null` when the source
   * has none. `GodotMediaStreamPlayer` does this for a whole stream.
   */
  openVideo(): DeviceVideoOutput | null {
    return this.open(this.source.openVideo)
  }

  /** Not in browsers: the sound as an AudioStream of Godot, or `null`. */
  openAudio(): DeviceAudioOutput | null {
    return this.open(this.source.openAudio)
  }

  private open<T>(output: (() => T | null) | undefined): T | null {
    return this.readyState === 'ended' ? null : (output?.call(this.source) ?? null)
  }

  stop(): void {
    if (this.readyState === 'ended') {
      return
    }

    this.readyState = 'ended'
    this.source.stop()
  }

  get [Symbol.toStringTag](): string {
    return 'MediaStreamTrack'
  }
}

/** The platform added a track to a stream or took one away. */
export class GodotMediaStreamTrackEvent extends GodotEvent {
  readonly track: GodotMediaStreamTrack

  constructor(type: string, init: { track: GodotMediaStreamTrack }) {
    super(type)
    this.track = init.track
  }
}

/** A device adapter's stream has functions for tracks that are no web objects yet. */
function isDeviceStream(
  source: DeviceMediaStream | Iterable<GodotMediaStreamTrack>,
): source is DeviceMediaStream {
  return !(Symbol.iterator in source)
}

export class GodotMediaStream extends GodotEventTarget {
  readonly id: string
  onaddtrack: ((event: GodotMediaStreamTrackEvent) => void) | null = null
  onremovetrack: ((event: GodotMediaStreamTrackEvent) => void) | null = null

  private readonly tracks: GodotMediaStreamTrack[]

  /**
   * As in a browser: empty, with the tracks of another stream or with these
   * tracks. The stream of a device adapter gives its `id` too.
   */
  constructor(
    source:
      | GodotMediaStream
      | DeviceMediaStream
      | Iterable<GodotMediaStreamTrack> = [],
  ) {
    super()
    if (source instanceof GodotMediaStream) {
      this.id = randomUUID()
      this.tracks = source.getTracks()
    } else if (isDeviceStream(source)) {
      this.id = source.id
      this.tracks = source
        .getTracks()
        .map((track) => new GodotMediaStreamTrack(track))
    } else {
      this.id = randomUUID()
      this.tracks = [...new Set(source)]
    }
  }

  addTrack(track: GodotMediaStreamTrack): void {
    if (!this.tracks.includes(track)) this.tracks.push(track)
  }

  removeTrack(track: GodotMediaStreamTrack): void {
    const index = this.tracks.indexOf(track)
    if (index !== -1) this.tracks.splice(index, 1)
  }

  /** @internal The platform changes the tracks: the app hears of it. */
  _changeTrack(type: 'addtrack' | 'removetrack', track: GodotMediaStreamTrack): void {
    if (this.tracks.includes(track) === (type === 'addtrack')) return
    if (type === 'addtrack') this.addTrack(track)
    else this.removeTrack(track)
    fireEvent(this, new GodotMediaStreamTrackEvent(type, { track }))
  }

  get active(): boolean {
    return this.tracks.some((track) => track.readyState === 'live')
  }

  getTracks(): GodotMediaStreamTrack[] {
    return [...this.tracks]
  }

  getAudioTracks(): GodotMediaStreamTrack[] {
    return this.tracks.filter((track) => track.kind === 'audio')
  }

  getVideoTracks(): GodotMediaStreamTrack[] {
    return this.tracks.filter((track) => track.kind === 'video')
  }

  getTrackById(trackId: string): GodotMediaStreamTrack | null {
    return this.tracks.find((track) => track.id === trackId) ?? null
  }

  get [Symbol.toStringTag](): string {
    return 'MediaStream'
  }
}

function isMediaDevicesAdapter(value: unknown): value is MediaDevicesAdapter {
  if (typeof value !== 'object' || value === null) {
    return false
  }

  const candidate = value as Partial<MediaDevicesAdapter>
  return (
    candidate.capability === 'media-devices' &&
    typeof candidate.getUserMedia === 'function'
  )
}

export function getRegisteredMediaDevicesAdapter(): MediaDevicesAdapter | null {
  const adapter = deviceCapabilities.getAdapter('media-devices')
  return isMediaDevicesAdapter(adapter) ? adapter : null
}

function requireRegisteredMediaDevicesAdapter(): MediaDevicesAdapter {
  const adapter = getRegisteredMediaDevicesAdapter()
  if (adapter) {
    return adapter
  }

  throw createDeviceCapabilityError('missing-plugin', 'media-devices', {
    message:
      'No media devices adapter is registered. Register a @vue-godot/device MediaDevicesAdapter before using navigator.mediaDevices.getUserMedia().',
  })
}

async function requireSupportedMediaDevicesAdapter(): Promise<
  MediaDevicesAdapter
> {
  const adapter = requireRegisteredMediaDevicesAdapter()
  await requireCapability('media-devices')
  return adapter
}

function hasRequestedTrackKind(
  constraints: GodotMediaStreamConstraints,
): boolean {
  return Boolean(constraints.audio || constraints.video)
}

function normalizeConstraints(
  constraints: GodotMediaStreamConstraints,
): GodotMediaStreamConstraints {
  if (
    typeof constraints !== 'object' ||
    constraints === null ||
    !hasRequestedTrackKind(constraints)
  ) {
    throw new TypeError(
      'getUserMedia() requires audio and/or video constraints.',
    )
  }

  return constraints
}

function toMediaDevicesError(
  error: unknown,
): GodotMediaDevicesError | GodotOverconstrainedError {
  if (error instanceof GodotMediaDevicesError) {
    return error
  }

  if (isDeviceConstraintError(error)) {
    return new GodotOverconstrainedError(error.constraint, error.message)
  }

  const deviceError = isDeviceCapabilityError(error) ? error : null
  if (deviceError?.code === 'permission-denied') {
    return new GodotMediaDevicesError('NotAllowedError', deviceError.message, {
      cause: error,
    })
  }

  if (deviceError?.code === 'export-misconfiguration') {
    return new GodotMediaDevicesError('NotReadableError', deviceError.message, {
      cause: error,
    })
  }

  return new GodotMediaDevicesError(
    // Any other failure comes from a device that is there, e.g. it is in use.
    deviceError ? 'NotFoundError' : 'NotReadableError',
    error instanceof Error
      ? error.message
      : 'No media device stream is available.',
    { cause: error },
  )
}

export type GodotMediaDeviceKind = DeviceMediaDevice['kind']

/** As in a browser, only `kind` has a value before the user allows the devices of that kind. */
export class GodotMediaDeviceInfo {
  readonly deviceId: string
  readonly kind: GodotMediaDeviceKind
  readonly label: string
  /** Always empty: no platform package knows which devices belong together. */
  readonly groupId = ''

  constructor({ deviceId, kind, label }: DeviceMediaDevice) {
    this.deviceId = deviceId
    this.kind = kind
    this.label = label
  }

  toJSON(): DeviceMediaDevice & { groupId: string } {
    const { deviceId, kind, label, groupId } = this
    return { deviceId, kind, label, groupId }
  }

  get [Symbol.toStringTag](): string {
    return 'MediaDeviceInfo'
  }
}

const PERMISSIONS: Record<GodotMediaDeviceKind, string> = {
  audioinput: 'microphone',
  videoinput: 'camera',
}

async function listDevices(adapter: MediaDevicesAdapter): Promise<readonly DeviceMediaDevice[]> {
  try {
    if (!adapter.enumerateDevices) {
      throw new Error(`${adapter.pluginName ?? 'The media devices adapter'} cannot list its devices.`)
    }
    return await adapter.enumerateDevices()
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : 'The devices cannot be listed.'
    throw new GodotMediaDevicesError('NotSupportedError', message, { cause })
  }
}

export class GodotMediaDevices {
  /**
   * The devices that the platform package knows, the standard one first. It asks
   * the user nothing and opens no device. Without the permission it gives one
   * empty entry for each kind that is there.
   */
  async enumerateDevices(): Promise<GodotMediaDeviceInfo[]> {
    const adapter = getRegisteredMediaDevicesAdapter()
    if (!adapter) return []
    const devices = await listDevices(adapter)
    const lists = (['audioinput', 'videoinput'] as const).map(async (kind) => {
      const ofKind = devices.filter((device) => device.kind === kind)
      if (ofKind.length === 0) return []
      const isAllowed = (await queryDevicePermission(PERMISSIONS[kind])) === 'granted'
      return isAllowed ? ofKind : [{ deviceId: '', kind, label: '' }]
    })
    return (await Promise.all(lists)).flat().map((device) => new GodotMediaDeviceInfo(device))
  }

  async getUserMedia(
    constraints: GodotMediaStreamConstraints,
  ): Promise<GodotMediaStream> {
    const normalizedConstraints = normalizeConstraints(constraints)

    try {
      const adapter = await requireSupportedMediaDevicesAdapter()
      return new GodotMediaStream(
        await adapter.getUserMedia(normalizedConstraints),
      )
    } catch (error) {
      throw toMediaDevicesError(error)
    }
  }
}

export const mediaDevices = new GodotMediaDevices()
