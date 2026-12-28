// The time of a frame with 0, 1, 4 and 9 screens: `npm run bench`. Each screen has the same size in the view.
import { htmlPlugin, Screen3D } from '@vue-godot/html'
import { createApp } from '@vue-godot/runtime-tscn'
import { Camera3D, DisplayServer, Node3D, OS, Rect2, RenderingServer, SubViewport, Time, Vector3 } from 'godot'
import { h, nextTick } from 'vue'
import { frames, root, tree } from '../../../../../packages/browser/test/runtime/screen-3d-world'
import { picture, save } from '../../../../../packages/browser/test/runtime/screen-3d-camera'
import { below } from '../nodes'
import { openPage } from '../page/television'
import NodePanel from './NodePanel.vue'
import loadBenchStyles from './page/bench.css?table'
import PagePanel from './page/PagePanel.vue'
import { step } from './state'

interface Job {
  frames: number
  /** The order of the cases: the script changes it from run to run. */
  cases: Case[]
}
interface Case {
  route: 'nodes' | 'page'
  screens: number
  moving: boolean
  /** The camera looks away. */
  away: boolean
}
export interface Result extends Case {
  /** Milliseconds from frame to frame. */
  frame: number[]
  /** Milliseconds of the graphics card for the view and all pictures. */
  gpu: number[]
  /** Milliseconds of Vue for one step on all screens. */
  vue: number[]
}

const RESOLUTION = [1280, 720] as const
const WIDTH = 1.6
const place = (index: number): Vector3 => new Vector3(((index % 3) - 1) * 1.7, (1 - Math.floor(index / 3)) * 0.98, 0)
/** The one in the middle is the first. */
const PLACES = [4, 0, 1, 2, 3, 5, 6, 7, 8].map(place)

function open({ route, screens }: Case, room: Node3D): () => void {
  if (route === 'nodes') {
    const app = createApp({ render: () => PLACES.slice(0, screens).map((position) => h(Screen3D, { position, resolution: RESOLUTION, width: WIDTH }, () => h(NodePanel))) })
    app.use(htmlPlugin)
    app.mount(room)
    return () => app.unmount()
  }
  const pages = PLACES.slice(0, screens).map((position) => {
    const page = openPage(PagePanel, loadBenchStyles, { resolution: RESOLUTION, width: WIDTH })
    page.screen.node.position = position
    room.add_child(page.screen.node)
    return page
  })
  return () => pages.forEach((page) => page.close())
}

const now = (): number => Number(Time.get_ticks_usec()) / 1000

async function measure(job: Job, wanted: Case, camera: Camera3D, room: Node3D): Promise<Result> {
  const close = open(wanted, room)
  camera.rotation = new Vector3(0, wanted.away ? Math.PI : 0, 0)
  // Godot keeps the last time of a picture that it did not draw again.
  const pictures = wanted.moving && !wanted.away ? [...below(room)].filter((item) => item instanceof SubViewport) : []
  const viewports = [root().get_viewport_rid(), ...pictures.map((item) => item.get_viewport_rid())]
  for (const viewport of viewports) RenderingServer.viewport_set_measure_render_time(viewport, true)
  await frames(60)

  const result: Result = { ...wanted, frame: [], gpu: [], vue: [] }
  let last = now()
  for (let frame = 0; frame < job.frames; frame++) {
    if (wanted.moving) {
      const start = now()
      step.value++
      await nextTick()
      result.vue.push(now() - start)
    }
    await frames(0)
    const time = now()
    result.frame.push(time - last)
    last = time
    result.gpu.push(viewports.reduce((sum, viewport) => sum + Number(RenderingServer.viewport_get_measured_render_time_gpu(viewport)), 0))
  }
  if (OS.get_environment('PICTURES')) save(await picture(2), `bench-${wanted.route}-${wanted.screens}${wanted.away ? '-away' : ''}`)
  close()
  await frames(5)
  return result
}

export async function runBench(node: Node3D): Promise<void> {
  const job = JSON.parse(OS.get_environment('SCREEN_3D_BENCH')) as Job
  const camera = new Camera3D()
  camera.position = new Vector3(0, 0, 2.6)
  camera.fov = 62
  const room = new Node3D()
  node.add_child(camera)
  node.add_child(room)
  camera.make_current()
  // The view goes into its texture and not to the display, which would hold each frame back to its own rate.
  const view = root().get_viewport_rid()
  RenderingServer.viewport_attach_to_screen(view, new Rect2(), Number(DisplayServer.INVALID_WINDOW_ID))
  RenderingServer.viewport_set_update_mode(view, RenderingServer.ViewportUpdateMode.VIEWPORT_UPDATE_ALWAYS)
  try {
    for (const wanted of job.cases) console.log(`BENCH ${JSON.stringify(await measure(job, wanted, camera, room))}`)
    console.log('BENCH-DONE')
  } catch (error) {
    console.error('BENCH-FAILED', error instanceof Error ? `${error.message}\n${error.stack}` : error)
  }
  tree().quit(0)
}
