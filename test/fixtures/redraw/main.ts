// Things that move, each with Godot drawing all the time and with `run/low_processor_mode`, where it draws only what
// changed. `scripts/test-redraw.mjs` runs this and compares the frames.
import '../../../packages/dom/bench/browser'
import { document } from '../../../packages/dom/src/install'
import { SceneView } from '../../../packages/dom/src/godot/scene-view'
import type { GodotViewElement } from '../../../packages/dom/src/view'
import { SurfaceHost } from '@vue-godot/css/host'
import {
  BoxMesh,
  Camera3D,
  Control,
  Engine,
  FileAccess,
  GPUParticles3D,
  MeshInstance3D,
  Node,
  Node3D,
  OS,
  ParticleProcessMaterial,
  RenderingServer,
  ResourceLoader,
  Shader,
  ShaderMaterial,
  Time,
  Vector3,
  VideoStreamPlayer,
} from 'godot'
import { createHost, type SurfaceJob } from '../../../packages/dom/bench/hosts'

interface Job extends SurfaceJob {
  seconds: number
  rounds: number
  fps: number
  /** Names of the scenes, or none for all. */
  only: string[]
  out: string
}
/** What was drawn in one measurement. The gaps are milliseconds between two drawn frames. */
export interface Drawn {
  low: boolean
  frames: number
  seconds: number
  gaps: number[]
}

const now = (): number => Number(Time.get_ticks_usec()) / 1000
const wait = (ms: number): Promise<void> =>
  new Promise((done) => setTimeout(done, ms))

const element = (name: string, className: string): HTMLElement => {
  const made = document.createElement(name) as unknown as HTMLElement
  made.className = className
  document.body.append(made as never)
  return made
}

/** A box and a camera that sees it. */
function addBox(scene: Node): MeshInstance3D {
  const camera = new Camera3D()
  camera.position = new Vector3(0, 0, 4)
  camera.current = true
  const box = new MeshInstance3D()
  box.mesh = new BoxMesh()
  scene.add_child(camera)
  scene.add_child(box)
  return box
}

/** Starts when the scene is in the tree, as a tween needs. */
function turn(box: MeshInstance3D): void {
  const start = (): void => {
    box
      .create_tween()
      .set_loops()
      .tween_property(box, 'rotation:y', Math.PI * 2, 2)
      .from(0)
  }
  if (box.is_inside_tree()) start()
  else box.tree_entered.connect(start)
}

export default class Redraw extends Control {
  private readonly drawn: number[] = []
  private next: (() => void) | null = null
  /** Counts the pictures of this video, not the frames of the app. */
  private video: VideoStreamPlayer | null = null
  private picture = ''

  _ready(): void {
    this.run().then(
      () => this.get_tree().quit(0),
      (error: Error) => {
        console.error(`[redraw] ${error.message}\n${error.stack}`)
        this.get_tree().quit(1)
      },
    )
  }

  /** Each starts something that moves and returns how to stop it. */
  private readonly scenes: Record<string, () => () => void> = {
    rest: () => {
      const box = element('p', 'box')
      box.textContent = 'Nothing moves here'
      return () => box.remove()
    },
    'CSS animation': () => {
      const box = element('div', 'box spin')
      return () => box.remove()
    },
    'CSS animation of opacity': () => {
      const box = element('div', 'box fade')
      return () => box.remove()
    },
    'CSS transition': () => {
      const box = element('div', 'box slide')
      box.getBoundingClientRect()
      box.classList.add('far')
      return () => box.remove()
    },
    'smooth scroll': () => {
      const list = element('div', 'list')
      for (let index = 0; index < 100; index++) {
        const row = document.createElement('p')
        row.className = 'row'
        row.textContent = `Row ${index}`
        list.append(row as never)
      }
      let down = true
      const go = (): void => {
        list.scrollTo({ top: down ? 5000 : 0, behavior: 'smooth' })
        down = !down
      }
      list.addEventListener('scrollend', go)
      go()
      return () => list.remove()
    },
    'text from requestAnimationFrame': () => {
      const text = element('p', 'box')
      let on = true
      const step = (): void => {
        if (!on) return
        text.textContent = `${Math.round(now())}`
        requestAnimationFrame(step)
      }
      step()
      return () => {
        on = false
        text.remove()
      }
    },
    'caret of a field': () => {
      const field = element('input', 'field')
      field.focus()
      return () => field.remove()
    },
    video: () => {
      const player = new VideoStreamPlayer()
      player.stream = ResourceLoader.load('res://video.ogv') as never
      player.loop = true
      this.add_child(player)
      player.play()
      this.video = player
      return () => {
        this.video = null
        player.queue_free()
      }
    },
    'turning 3D box': () => this.world(turn),
    '3D box in a <godot-view>': () => {
      const scene = new Node3D()
      const view = new SceneView(scene)
      const box = addBox(scene)
      const place = element('godot-view', 'box')
      view.attach(place as unknown as GodotViewElement)
      turn(box)
      return () => {
        view.dispose()
        place.remove()
      }
    },
    '3D shader with TIME': () =>
      this.world((box) => {
        const shader = new Shader()
        shader.code =
          'shader_type spatial; void fragment() { ALBEDO = vec3(fract(TIME)); }'
        const material = new ShaderMaterial()
        material.shader = shader
        box.material_override = material
      }),
    '3D particles': () =>
      this.world((box) => {
        const particles = new GPUParticles3D()
        particles.process_material = new ParticleProcessMaterial()
        particles.draw_pass_1 = new BoxMesh()
        box.add_child(particles)
      }),
  }

  private world(fill: (box: MeshInstance3D) => void): () => void {
    const scene = new Node3D()
    this.add_child(scene)
    fill(addBox(scene))
    return () => scene.queue_free()
  }

  /** Whether this frame differs, as far as a video can tell. */
  private showsNewPicture(): boolean {
    if (!this.video) return true
    const image = this.video.get_video_texture()?.get_image()
    const picture = image ? image.get_data().hex_encode() : ''
    const isNew = picture !== this.picture
    this.picture = picture
    return isNew
  }

  private async measure(seconds: number, low: boolean): Promise<Drawn> {
    this.drawn.length = 0
    const start = now()
    await wait(seconds * 1000)
    const times = [...this.drawn]
    return {
      low,
      frames: times.length,
      seconds: (now() - start) / 1000,
      gaps: times.slice(1).map((time, index) => time - times[index]),
    }
  }

  /** Milliseconds from a change after some rest to the end of its frame. */
  private async answer(low: boolean): Promise<{ low: boolean; ms: number[] }> {
    const text = element('p', 'box')
    const ms: number[] = []
    for (let index = 0; index < 12; index++) {
      await wait(80 + index * 3)
      const start = now()
      const shown = new Promise<void>((done) => (this.next = done))
      text.textContent = `Change ${index}`
      await shown
      ms.push(now() - start)
    }
    text.remove()
    return { low, ms }
  }

  private async run(): Promise<void> {
    await Promise.resolve()
    const job = JSON.parse(
      FileAccess.get_file_as_string(String(OS.get_cmdline_user_args().get(0))),
    ) as Job
    const setting = OS.low_processor_usage_mode
    Engine.max_fps = job.fps
    document.attach(createHost(new SurfaceHost(), this, job), {
      width: job.viewport[0],
      height: job.viewport[1],
      pixelRatio: 1,
      dark: false,
      reducedMotion: false,
      hover: false,
      safeArea: [0, 0, 0, 0],
    })
    RenderingServer.frame_post_draw.connect(() => {
      if (this.showsNewPicture()) this.drawn.push(now())
      const { next } = this
      this.next = null
      next?.()
    })
    await wait(1000)

    const scenes: Record<string, Drawn[]> = {}
    const answers: { low: boolean; ms: number[] }[] = []
    for (let round = 0; round < job.rounds; round++) {
      // The other mode first in each second round.
      for (const low of round % 2 ? [true, false] : [false, true]) {
        OS.low_processor_usage_mode = low
        for (const [name, start] of Object.entries(this.scenes)) {
          if (job.only.length && !job.only.includes(name)) continue
          const stop = start()
          await wait(250)
          ;(scenes[name] ??= []).push(
            await this.measure(
              name === 'caret of a field' ? 1.7 : job.seconds,
              low,
            ),
          )
          stop()
          await wait(50)
        }
        answers.push(await this.answer(low))
      }
    }
    const file = FileAccess.open(job.out, FileAccess.ModeFlags.WRITE)
    file.store_string(JSON.stringify({ setting, scenes, answers }))
    file.close()
  }
}
