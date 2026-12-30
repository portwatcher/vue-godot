import { toSystemPath } from '../../files.js'
import { RenderingServer } from 'godot'
import { readNumber, readString } from '../../native.js'
import { VideoError } from '../../video.js'
import type { VideoAdapter, VideoErrorReason, VideoHandle, VideoRequest } from '../../video.js'
import type { MobilePlatform } from '../platform.js'
import type { MobileServicePart } from './part.js'
import { VideoScreen } from './video-screen.js'

const REASONS: readonly VideoErrorReason[] = ['network', 'decode', 'unsupported']

/** Seconds. A smaller step is the same place: the players count in milliseconds and stop between two pictures. */
const SAME = 0.1

/** What the players of both systems open. The codec decides later. */
const TYPES = /^(video\/(mp4|quicktime|3gpp|mp2t)|application\/(vnd\.apple\.mpegurl|x-mpegurl)|audio\/(mpegurl|x-mpegurl))\b/i
const ANDROID_TYPES = /^video\/(webm|x-matroska|ogg)\b/i

interface Session {
  draw(): void
  handle(data: unknown): void
}

export function createVideo({ native, os, status, pluginName }: MobilePlatform): MobileServicePart {
  let nextId = 1
  const sessions = new Map<number, Session>()
  const isAndroid = os === 'Android'

  /** The picture of the decoder can become a texture of this renderer only. */
  const problem = (): string | null => {
    const driver = String(RenderingServer.get_current_rendering_driver_name())
    return driver.startsWith('opengl3') ? null : `Videos on ${os} need the Compatibility renderer, and this app uses ${driver || 'none'}.`
  }

  const open = (request: VideoRequest): VideoHandle => {
    const missing = status('video')
    const reason = missing.state === 'supported' ? problem() : (missing.message ?? missing.state)
    if (reason) throw new VideoError('unsupported', reason)

    const id = nextId++
    const screen = new VideoScreen(isAndroid)
    let [width, height, frames, dropped, readyState, duration] = [0, 0, 0, 0, 1, NaN]
    let [volume, rate] = [1, 1]
    /** Where a seek goes, in milliseconds, until it is there: the players still tell the old place. */
    let target: number | null = null
    let isReady = false
    let begin!: () => void
    let refuse!: (error: VideoError) => void
    const ready = new Promise<void>((resolve, reject) => ([begin, refuse] = [resolve, reject]))

    const update = (data: unknown): void => {
      width = readNumber(data, 'width') || width
      height = readNumber(data, 'height') || height
      dropped = readNumber(data, 'dropped')
      readyState = readNumber(data, 'readyState') || 1
      const length = readNumber(data, 'duration') / 1000
      // Negative: it has no end.
      duration = length < 0 ? Infinity : length
    }
    const release = (): void => {
      if (!sessions.delete(id)) return
      native.closeVideo(id)
      screen.close()
    }
    const handle: VideoHandle = {
      ready,
      get texture() {
        return screen.texture
      },
      get width() {
        return width
      },
      get height() {
        return height
      },
      get frames() {
        return frames
      },
      get dropped() {
        return dropped
      },
      get duration() {
        return duration
      },
      get position() {
        return target === null ? native.readVideoPosition(id) : target / 1000
      },
      get readyState() {
        return readyState
      },
      get buffered() {
        return native.readVideoBuffered(id)
      },
      play(from) {
        if (Math.abs(from - this.position) > SAME) this.seek(from)
        native.playVideo(id)
      },
      stop: () => native.pauseVideo(id),
      seek(to) {
        target = Math.round(to * 1000)
        native.seekVideo(id, target)
      },
      set(newVolume, newRate) {
        if (newVolume === volume && newRate === rate) return
        ;[volume, rate] = [newVolume, newRate]
        native.setVideo(id, volume, rate)
      },
      release,
    }
    sessions.set(id, {
      draw() {
        const frame = native.takeVideoFrame(id)
        if (!frame) return
        ;({ width, height } = frame)
        screen.draw(frame)
        frames++
        request.onFrame()
      },
      handle(data) {
        switch (readString(data, 'what')) {
          case 'state':
            update(data)
            if (isReady) return request.onChange()
            isReady = true
            return begin()
          case 'seeked':
            // An answer to an older seek comes too.
            if (readNumber(data, 'to') !== target) return
            target = null
            return request.onSeeked()
          case 'ended':
            return request.onEnd()
          case 'paused':
            return request.onPause()
          case 'failed': {
            const reason = REASONS.find((entry) => entry === readString(data, 'reason')) ?? 'unsupported'
            const message = readString(data, 'error')
            if (isReady) return request.onError(reason, message)
            return refuse(new VideoError(reason, message || undefined))
          }
        }
      },
    })
    native.openVideo(id, { url: toSystemPath(request.url), preload: request.preload, target: screen.target })
    return handle
  }

  const adapter: VideoAdapter = {
    capability: 'video',
    pluginName,
    getStatus: () => status('video'),
    openVideo: open,
    canPlayVideo: (type) => (TYPES.test(type) || (isAndroid && ANDROID_TYPES.test(type)) ? 'maybe' : ''),
  }
  return {
    adapter,
    events: {
      'video-frame': () => {
        for (const session of [...sessions.values()]) session.draw()
      },
      video: (data) => sessions.get(readNumber(data, 'id'))?.handle(data),
    },
  }
}
