import './browser'
import { document } from '../src/install'
import { SurfaceHost } from '@vue-godot/css/host'
import { Control, FileAccess, OS, RenderingServer, Vector2 } from 'godot'
import { createVideoLoader } from '../src/godot'
import type { HTMLVideoElement } from '../src/index'
import { createHost, type SurfaceJob } from './hosts'

type Job = SurfaceJob & { file: string; address: string; out: string }
const EVENTS = 'loadstart loadedmetadata loadeddata canplay play playing seeking seeked pause ended error'.split(' ')
const wait = (ms: number): Promise<void> => new Promise((done) => void setTimeout(done, ms))

/** Plays a file of three seconds: red, green and blue. */
export default class VideoProof extends Control {
  private checks: { name: string; passed: boolean; found: string }[] = []

  _ready(): void {
    const job = JSON.parse(FileAccess.get_file_as_string(OS.get_cmdline_user_args().get(0))) as Job
    void this.run(job)
      .catch((error: unknown) => this.check('no error', String(error), ''))
      .then(() => {
        const out = FileAccess.open(job.out, FileAccess.ModeFlags.WRITE)!
        out.store_string(JSON.stringify({ checks: this.checks }))
        out.close()
        this.get_tree().quit()
      })
  }
  private check(name: string, found: unknown, expected: unknown): void {
    const [text, wanted] = [JSON.stringify(found), JSON.stringify(expected)]
    this.checks.push({ name, passed: text === wanted, found: text === wanted ? text : `${text}, expected ${wanted}` })
  }
  /** The strongest colour in the middle of the first box. */
  private async color(): Promise<string> {
    await wait(100)
    RenderingServer.force_draw()
    const pixel = this.get_viewport()!.get_texture().get_image().get_pixel(80, 80)
    const strong = [['red', pixel.r], ['green', pixel.g], ['blue', pixel.b]].filter(([, value]) => Number(value) > 0.5)
    return strong.length === 1 ? String(strong[0][0]) : `${pixel}`
  }

  private async run(job: Job): Promise<void> {
    const host = createHost(new SurfaceHost(), this, job)
    const [width, height] = job.viewport
    host.control.size = new Vector2(width, height)
    document.attach(host, { width, height, pixelRatio: 1, dark: false, reducedMotion: false, hover: false, safeArea: [0, 0, 0, 0] })
    document.platform = createVideoLoader(this)
    const video = document.createElement('video') as HTMLVideoElement
    video.className = 'w-40 h-40'
    const log: string[] = []
    for (const type of EVENTS) video.addEventListener(type, () => log.push(type))
    const until = async (type: string): Promise<void> => {
      for (let count = 0; count < 100 && !log.includes(type); count++) await wait(50)
    }
    video.src = job.address
    document.body.append(video)
    await until('canplay')
    this.check('loads from the network', [log.splice(0), video.videoWidth, video.videoHeight, Math.round(video.duration), video.paused], [['loadstart', 'loadedmetadata', 'loadeddata', 'canplay'], 128, 72, 3, true])
    this.check('shows the first picture', await this.color(), 'red')
    await wait(300)
    this.check('stands still', video.currentTime < 0.2, true)

    video.currentTime = 1.5
    await until('seeked')
    this.check('a seek while it is stopped', [log.splice(0), await this.color(), Math.round(video.currentTime * 10) / 10, video.paused], [['seeking', 'seeked'], 'green', 1.5, true])

    video.muted = true
    await video.play()
    await wait(700)
    const moved = video.currentTime
    this.check('plays on from there', [moved > 1.9 && moved < 2.6, await this.color(), video.getVideoPlaybackQuality().totalVideoFrames > 10], [true, 'blue', true])
    await until('ended')
    this.check('ends', [log.splice(0), video.ended, video.paused, Math.round(video.currentTime)], [['play', 'playing', 'pause', 'ended'], true, true, 3])

    video.loop = true
    await video.play()
    this.check('starts again', [await this.color(), video.currentTime < 0.6], ['red', true])
    video.currentTime = 2.8
    await wait(600)
    this.check('goes round', [video.currentTime < 1, video.paused, await this.color()], [true, false, 'red'])

    log.length = 0
    video.remove()
    await wait(100)
    this.check('stops outside of the page', [video.paused, this.get_child_count()], [true, 1])

    const broken = document.createElement('video') as HTMLVideoElement
    broken.src = 'https://example.com/film.mp4'
    const error = await broken.play().then(() => '', (reason: Error) => reason.name)
    this.check('says that it cannot play MP4', [error, broken.error?.code, broken.canPlayType('video/mp4'), broken.canPlayType('video/ogg')], ['NotSupportedError', 4, '', 'maybe'])
  }
}
