import { Callable, DirAccess, FileAccess, Node, PackedByteArray, SceneTree, VideoStreamPlayer, VideoStreamTheora } from 'godot'
import type { Platform, PlayingVideo, VideoRequest } from '../platform.js'
import { download, localPath } from './files.js'

type VideoPlatform = Required<Pick<Platform, 'loadVideo' | 'canPlayVideo'>>

export interface VideoLoaderOptions {
  /** Maps the address of a video, for example `/intro.ogv` to `res://assets/intro.ogv`. */
  resolve?(url: string): string
  /** The audio bus of the player of Godot. Default `Master`. */
  bus?: string
  /** `openVideo` and `canPlayVideo` of `@vue-godot/device/video`: the decoder of the phone, for MP4 and HLS. */
  openVideo?: VideoPlatform['loadVideo']
  canPlayVideo?: VideoPlatform['canPlayVideo']
}

const OGV = /\.ogv(?:$|[?#])/i
const DIRECTORY = 'user://video-cache'
let lastFile = 0

/** `VideoStreamTheora` reads only files. */
async function toFile(url: string): Promise<{ path: string; remove(): void }> {
  if (/^(res|user):/.test(url)) return { path: url, remove: () => undefined }
  const { bytes } = await download(url)
  DirAccess.make_dir_recursive_absolute(DIRECTORY)
  const path = `${DIRECTORY}/${Date.now()}-${++lastFile}.ogv`
  const file = FileAccess.open(path, FileAccess.ModeFlags.WRITE)
  if (!file) throw new Error('The video cannot be stored')
  file.store_buffer(PackedByteArray.fromTypedArray(bytes))
  file.close()
  return { path, remove: () => void DirAccess.remove_absolute(path) }
}

/** Ogg Theora, the only format that Godot decodes by itself. The processor does it, so it is for short and small videos. */
function playTheora(parent: Node, url: string, bus: string, request: VideoRequest): PlayingVideo {
  const player = new VideoStreamPlayer()
  let remove = (): void => undefined
  let [released, runs, began, isReady] = [false, false, false, false]
  let [frames, last, duration] = [0, -1, NaN]
  /** The place of a video that has not begun, or that is at its end. */
  let place = 0
  /** A stopped video shows the picture of a seek, and then stands still again. */
  let shows = 0
  const tree = parent.get_tree() as SceneTree
  const texture = () => (began ? player.get_video_texture() : null)

  const begin = (): void => {
    if (began && player.is_playing()) return
    began = true
    player.paused = false
    player.play()
    if (place > 0) player.stream_position = place
  }
  const show = (): void => {
    begin()
    player.paused = false
    shows = 2
  }
  const eachFrame = new Callable(() => {
    if (released || !began || !player.is_playing()) return
    const position = Number(player.stream_position)
    if (position !== last) {
      last = position
      frames++
      if (!isReady && texture()?.get_width()) {
        isReady = true
        known()
      }
      if (isReady) request.onFrame()
    }
    if (shows > 0 && --shows === 0) {
      if (!runs) player.paused = true
      if (isReady) request.onSeeked()
    }
  })
  let known!: () => void
  const size = new Promise<void>((resolve) => (known = resolve))
  const open = async (): Promise<void> => {
    const file = await toFile(url)
    if (released) return file.remove()
    remove = file.remove
    const stream = new VideoStreamTheora()
    stream.file = file.path
    player.stream = stream
    player.bus = bus
    player.visible = false
    parent.add_child(player)
    player.finished.connect(new Callable(() => {
      place = duration
      runs = false
      request.onEnd()
    }))
    duration = Number(player.get_stream_length())
    if (!duration) throw new Error('The video has no format that Godot can play')
    tree.process_frame.connect(eachFrame)
    show()
    await size
  }
  return {
    ready: open(),
    get texture() {
      return texture()
    },
    get width() {
      return isReady ? Number(texture()?.get_width() ?? 0) : 0
    },
    get height() {
      return isReady ? Number(texture()?.get_height() ?? 0) : 0
    },
    get frames() {
      return frames
    },
    dropped: 0,
    get duration() {
      return duration
    },
    get position() {
      return began && player.is_playing() ? Number(player.stream_position) : place
    },
    readyState: 4,
    get buffered(): [number, number][] {
      return duration ? [[0, duration]] : []
    },
    play(from) {
      runs = true
      if (Math.abs(from - this.position) > 0.1) this.seek(from)
      begin()
      player.paused = false
    },
    stop() {
      runs = false
      place = this.position
      player.paused = true
    },
    seek(to) {
      place = to
      if (player.is_playing()) player.stream_position = to
      show()
    },
    set: (volume, rate) => {
      player.volume = volume
      player.speed_scale = rate
    },
    release: () => {
      if (released) return
      released = true
      if (tree.process_frame.is_connected(eachFrame)) tree.process_frame.disconnect(eachFrame)
      player.stop()
      player.queue_free()
      remove()
    },
  }
}

/**
 * `platform.loadVideo` and `platform.canPlayVideo` for Godot. With `openVideo` of `@vue-godot/device/video` the phone plays
 * MP4 and HLS. Without it, and for `.ogv`, Godot plays Ogg Theora with players that become children of `parent`.
 */
export function createVideoLoader(parent: Node, { resolve = (url) => url, bus = 'Master', openVideo, canPlayVideo }: VideoLoaderOptions = {}): VideoPlatform {
  return {
    loadVideo: (request) => {
      const url = localPath(resolve(request.url))
      if (OGV.test(url)) return playTheora(parent, url, bus, request)
      if (openVideo) return openVideo({ ...request, url })
      throw new Error('Godot alone plays only Ogg Theora (.ogv). MP4 and HLS need `openVideo` of @vue-godot/device/video')
    },
    canPlayVideo: (type) => (/^(video|application)\/ogg\b(?!.*(vp8|vp9|opus|av1))/i.test(type) ? 'maybe' : (canPlayVideo?.(type) ?? '')),
  }
}
