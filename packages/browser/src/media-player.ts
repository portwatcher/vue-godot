import type { DeviceAudioOutput, DeviceVideoOutput } from '@vue-godot/device'
import {
  AudioServer,
  AudioStreamPlayer,
  Callable,
  Engine,
  SceneTree,
  Time,
  type AudioStream,
  type Node,
  type Texture2D,
} from 'godot'
import type { GodotMediaStream, GodotMediaStreamTrack } from './media-devices.js'

export interface GodotMediaStreamPlayerOptions {
  /** A node in the scene tree for the audio players. Default: the root. */
  parent?: Node
  /** The audio bus. Default `Master`. */
  bus?: string
  /** `false` plays only the sound, and no picture is decoded. */
  video?: boolean
  /** After each new picture, which can have another size, and when `texture` comes or goes. */
  onFrame?: () => void
  /** When the last track of the stream has ended. */
  onEnded?: () => void
}

/** The sound does not wait longer for a picture, in milliseconds: the other side can have its camera off. */
const PATIENCE = 1000

interface Sound {
  output: DeviceAudioOutput
  player: AudioStreamPlayer
}

/**
 * Not in browsers: shows the first video track of a stream as a texture and
 * plays all its audio tracks, with sound and picture together. It follows the
 * stream when its tracks change. Call `close()` at the end.
 */
export class GodotMediaStreamPlayer {
  private readonly parent: Node
  private readonly tree: SceneTree
  private readonly bus: string
  private readonly wantsVideo: boolean
  private readonly onFrame?: () => void
  private readonly onEnded?: () => void
  private readonly eachFrame = new Callable(() => this.update())
  private readonly sounds = new Map<GodotMediaStreamTrack, Sound>()
  private video: DeviceVideoOutput | null = null
  private videoTrack: GodotMediaStreamTrack | null = null
  private leader: DeviceAudioOutput | null = null
  private hadTexture = false
  private ownVolume = 1
  private isMuted = false
  private isPaused = false
  private isClosed = false
  private count = 0
  private begin!: () => void
  private hasBegun = false
  private hasEnded = false
  /** When the sound began without a picture. */
  private heardSince: number | null = null
  /** When there is something to see. Sound alone counts when no picture comes with it. */
  readonly ready = new Promise<void>((resolve) => (this.begin = resolve))

  constructor(
    readonly stream: GodotMediaStream,
    { parent, bus = 'Master', video = true, onFrame, onEnded }: GodotMediaStreamPlayerOptions = {},
  ) {
    const tree: unknown = Engine.get_main_loop()
    if (!(tree instanceof SceneTree)) {
      throw new Error('A MediaStream needs a SceneTree as the main loop to play.')
    }
    this.tree = tree
    this.parent = parent ?? tree.root
    this.bus = bus
    this.wantsVideo = video
    this.onFrame = onFrame
    this.onEnded = onEnded
    this.followTracks()
    tree.process_frame.connect(this.eachFrame)
  }

  /** `null` before the first picture, and while the track is not enabled. */
  get texture(): Texture2D | null {
    return this.videoTrack?.enabled && this.width > 0
      ? ((this.video?.texture as Texture2D | undefined) ?? null)
      : null
  }

  /** Of the picture, in pixels. */
  get width(): number {
    return this.video?.width ?? 0
  }

  get height(): number {
    return this.video?.height ?? 0
  }

  /** How many pictures there were. */
  get frames(): number {
    return this.count
  }

  /** From 0 to 1. */
  get volume(): number {
    return this.ownVolume
  }
  set volume(volume: number) {
    this.ownVolume = volume
  }

  get muted(): boolean {
    return this.isMuted
  }
  set muted(muted: boolean) {
    this.isMuted = muted
  }

  /** There is no sound, and the last picture stays, or the first one. The stream goes on meanwhile. */
  get paused(): boolean {
    return this.isPaused
  }
  set paused(paused: boolean) {
    this.isPaused = paused
  }

  private update(): void {
    this.followTracks()
    for (const [track, { player }] of this.sounds) {
      const silent = this.isMuted || this.isPaused || !track.enabled
      const volume = silent ? 0 : this.ownVolume
      if (player.volume_linear !== volume) player.volume_linear = volume
    }
    const isNew = this.video?.update(!this.isPaused || this.count === 0) ?? false
    if (isNew) this.count++
    if (!this.hasBegun && this.canBegin()) {
      this.hasBegun = true
      this.begin()
    }
    const hasTexture = this.texture !== null
    if (isNew || hasTexture !== this.hadTexture) this.onFrame?.()
    this.hadTexture = hasTexture
    const tracks = this.stream.getTracks()
    const isOver = tracks.length > 0 && tracks.every(({ readyState }) => readyState === 'ended')
    if (isOver && !this.hasEnded && !this.isClosed) this.onEnded?.()
    this.hasEnded = isOver
  }

  private canBegin(): boolean {
    if (this.count > 0) return true
    if (![...this.sounds.keys()].some(({ muted }) => !muted)) return false
    const now = Number(Time.get_ticks_msec())
    this.heardSince ??= now
    return !this.videoTrack || now - this.heardSince >= PATIENCE
  }

  private followTracks(): void {
    const tracks = this.stream.getTracks()
    for (const [track, sound] of this.sounds) {
      if (!tracks.includes(track) || track.readyState === 'ended') this.silence(track, sound)
    }
    for (const track of tracks) {
      if (track.kind !== 'audio' || this.sounds.has(track)) continue
      const output = track.openAudio()
      if (!output) continue
      const player = new AudioStreamPlayer()
      player.stream = output.stream as AudioStream
      // On the web the default is to give the browser a whole recording, and this one has no end.
      player.playback_type = AudioServer.PlaybackType.PLAYBACK_TYPE_STREAM
      player.bus = this.bus
      player.volume_linear = 0
      this.parent.add_child(player)
      player.play()
      this.sounds.set(track, { output, player })
    }
    const picture =
      (this.wantsVideo && tracks.find(({ kind }) => kind === 'video')) || null
    if (picture !== this.videoTrack) {
      this.video?.close()
      this.video = picture?.openVideo() ?? null
      this.videoTrack = picture
      this.leader = null
    }
    const [first] = this.sounds.values()
    const leader = first?.output ?? null
    if (this.video && leader !== this.leader) this.video.follow(leader)
    this.leader = leader
  }

  private silence(track: GodotMediaStreamTrack, { output, player }: Sound): void {
    if (output === this.leader) this.video?.follow(null)
    player.stop()
    player.queue_free()
    output.close()
    this.sounds.delete(track)
  }

  /** Frees the texture, the decoder and the audio players. */
  close(): void {
    if (this.isClosed) return
    this.isClosed = true
    this.tree.process_frame.disconnect(this.eachFrame)
    this.video?.close()
    this.video = null
    this.videoTrack = null
    for (const [track, sound] of [...this.sounds]) this.silence(track, sound)
  }
}
