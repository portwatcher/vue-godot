// What only the engine has, or what a headless Chrome cannot show: lists, Back, the picture loader, 3D.
import { BoxMesh, Camera3D, Color, DirAccess, FileAccess, MeshInstance3D, Node3D, PackedByteArray, StandardMaterial3D, SubViewport, type Texture2D, Time, Vector3, type Viewport } from 'godot'
import type { Document } from '../src/document'
import type { GodotViewElement, HTMLAudioElement, HTMLElement, HTMLImageElement, HTMLInputElement, HTMLSelectElement } from '../src/index'
import { createAudioLoader, createImageLoader, SceneView } from '../src/godot'
import type { Input } from './scenario'
import type { TestHost } from './slice-godot'

export interface Check {
  name: string
  passed: boolean
  found: string
}
interface Tools {
  document: Document
  host: TestHost
  input: Input
  frames(count: number): Promise<void>
  viewport: Viewport
  address: string
  picture: string
}

export async function runChecks({ document, host, input, frames, viewport, address, picture }: Tools): Promise<Check[]> {
  const checks: Check[] = []
  const equal = (name: string, found: unknown, expected: unknown): void => {
    const [a, b] = [JSON.stringify(found), JSON.stringify(expected)]
    checks.push({ name, passed: a === b, found: a === b ? a : `${a}, expected ${b}` })
  }
  const less = (name: string, found: number, limit: number): void => void checks.push({ name, passed: found < limit, found: `${found.toFixed(2)} < ${limit}` })
  const page = document.createElement('main')
  page.className = 'flex flex-col gap-3 p-4'
  const show = async (html: string): Promise<HTMLElement[]> => {
    page.innerHTML = html
    document.body.append(page)
    await frames(3)
    return page.children as HTMLElement[]
  }
  const tap = async (element: HTMLElement): Promise<void> => {
    const box = element.getBoundingClientRect()
    await input.tap(box.x + box.width / 2, box.y + box.height / 2)
  }
  const until = async (done: () => boolean): Promise<void> => {
    for (let count = 0; count < 1000 && !done(); count++) await frames(1)
  }
  document.documentElement.scrollTop = 0

  // The rows are not in the document, so the engine has to say where they are.
  const [select] = (await show('<select class="select w-full"><option value="a">First</option><option value="b">Second</option><option value="c">Third</option></select>')) as [HTMLSelectElement]
  const rows = (): HTMLElement[] => [...document._bridge.overlays].flatMap((overlay) => overlay.root.querySelectorAll('.vg-picker-option') as HTMLElement[])
  await tap(select)
  equal('select: the list opens', [rows().length, document.canHandleBack], [3, true])
  await frames(2)
  viewport.get_texture().get_image().save_png(picture.replace('.png', '.list.png'))
  await tap(rows()[2])
  equal('select: a tap chooses', [select.value, rows().length], ['c', 0])
  await tap(select)
  equal('select: Back closes the list', [document.handleBack(), rows().length, select.value], [true, 0, 'c'])
  await tap(select)
  await input.tap(200, 10)
  equal('select: a tap beside the list closes it', [rows().length, select.value], [0, 'c'])

  const [range] = (await show('<input type="range" min="0" max="100" class="w-full">')) as [HTMLInputElement]
  const track = range.getBoundingClientRect()
  await input.drag(track.x + track.width / 2, track.y + track.height / 2, track.right + 30, track.y + track.height / 2)
  equal('range: a drag to the end', range.value, '100')

  const [color] = (await show('<input type="color" value="#ff0000">')) as [HTMLInputElement]
  await tap(color)
  const [swatch] = [...document._bridge.overlays].flatMap((overlay) => overlay.root.querySelectorAll('button') as HTMLElement[]).filter((button) => button.getAttribute('aria-label') !== '#ff0000')
  await tap(swatch)
  equal('color: a tap in the palette', color.value, swatch.getAttribute('aria-label'))

  const [form] = await show('<form><input required class="input w-full"><button class="btn">Go</button></form>')
  await tap(form.querySelector('button') as HTMLElement)
  const [message] = document._bridge.overlays
  const [below, field] = [message.root.getBoundingClientRect(), form.firstElementChild!.getBoundingClientRect()]
  equal('validation: the message stands at the field', [message.root.textContent, below.width > 0, Math.abs(below.top - field.bottom) < 20], ['Please fill out this field.', true, true])
  equal('validation: Back has nothing to close', document.canHandleBack, false)

  // ------------------------------------------------------------- pictures
  const folder = 'user://check-images'
  if (DirAccess.dir_exists_absolute(folder)) {
    const names = DirAccess.get_files_at(folder)
    for (let index = 0; index < names.size(); index++) DirAccess.remove_absolute(`${folder}/${String(names.get(index))}`)
  }
  document.platform = { loadImage: createImageLoader({ directory: folder }) }
  const start = Number(Time.get_ticks_usec())
  const [big] = (await show(`<img class="h-32 w-24" src="${address}/big-1536x2048.png">`)) as [HTMLImageElement]
  let longest = 0
  let last = Number(Time.get_ticks_usec())
  await until(() => {
    const now = Number(Time.get_ticks_usec())
    longest = Math.max(longest, now - last)
    last = now
    return big.complete
  })
  const time = (last - start) / 1000
  const texture = host.textures.get(big._id) as Texture2D | undefined
  equal('img: decoded for its place, natural size kept', [texture?.get_width(), texture?.get_height(), big.naturalWidth, big.naturalHeight], [96, 128, 1536, 2048])
  less('img: longest frame while a 1536x2048 PNG loads, ms', longest / 1000, 30)
  checks.push({ name: 'img: from src to load, ms', passed: true, found: time.toFixed(0) })
  await show('')
  const [again] = (await show(`<img class="h-32 w-24" src="${address}/big-1536x2048.png">`)) as [HTMLImageElement]
  await until(() => again.complete)
  equal('img: the memory cache gives the same texture', host.textures.get(again._id) === texture, true)
  document.platform = { loadImage: createImageLoader({ directory: folder }) }
  const [disk] = (await show(`<img class="h-64 w-48" src="${address}/big-1536x2048.png">`)) as [HTMLImageElement]
  await until(() => disk.complete)
  equal('img: from the disk, in another size', (host.textures.get(disk._id) as Texture2D | undefined)?.get_width(), 192)

  // ---------------------------------------------------------------- sound
  const tone = 'user://check tone é.wav'
  const wave = FileAccess.open(tone, FileAccess.ModeFlags.WRITE)!
  wave.store_buffer(PackedByteArray.fromTypedArray(silentWave(0.5)))
  wave.close()
  document.platform = { loadAudio: createAudioLoader(viewport) }
  const players = viewport.get_child_count()
  const audio = document.createElement('audio') as HTMLAudioElement
  let ends = 0
  audio.addEventListener('ended', () => ends++)
  audio.src = tone
  await audio.play()
  equal('audio: length of the file', audio.duration, 0.5)
  await until(() => audio.currentTime > 0.1)
  audio.pause()
  const held = audio.currentTime
  await frames(5)
  equal('audio: pause keeps the place', [audio.currentTime === held, held < 0.5], [true, true])
  await audio.play()
  await until(() => ends > 0)
  equal('audio: ends once', [audio.ended, audio.paused, audio.currentTime], [true, true, 0.5])
  audio.src = 'user://missing.mp3'
  equal('audio: a missing file', await audio.play().catch((error: Error) => error.name), 'NotSupportedError')
  await frames(3)
  equal('audio: no player is left', viewport.get_child_count(), players)

  // -------------------------------------------------------------- 3D scene
  const scene = new Node3D()
  const cube = new MeshInstance3D()
  const mesh = new BoxMesh()
  mesh.size = new Vector3(4, 4, 1)
  const material = new StandardMaterial3D()
  material.shading_mode = 0 // SHADING_MODE_UNSHADED
  material.albedo_color = new Color(1, 0, 0)
  mesh.material = material
  cube.mesh = mesh
  const camera = new Camera3D()
  camera.position = new Vector3(0, 0, 3)
  scene.add_child(cube)
  scene.add_child(camera)
  const scenes = new SceneView(scene, { transparent: false })
  await show('<godot-view style="display: block; width: 200px; height: 100px"></godot-view><div style="height: 3000px"></div>')
  const view = page.firstElementChild as GodotViewElement
  let taps = 0
  view.addEventListener('click', () => taps++)
  const updates = (): boolean => scenes.viewport.render_target_update_mode === SubViewport.UpdateMode.UPDATE_ALWAYS
  scenes.attach(view)
  // The observers answer in the next animation frame, which is longer than a frame without vsync.
  await until(updates)
  await frames(4)
  const box = view.getBoundingClientRect()
  equal('godot-view: size of the picture', [scenes.viewport.size.x, scenes.viewport.size.y], [200, 100])
  const image = viewport.get_texture().get_image()
  const pixel = image.get_pixel(Math.round(box.x + 100), Math.round(box.y + 50))
  image.save_png(picture)
  equal('godot-view: the scene is on the screen', [pixel.r > 0.9, pixel.g < 0.1], [true, true])
  await tap(view)
  equal('godot-view: a tap arrives at the element', taps, 1)
  equal('godot-view: renders while it is visible', updates(), true)
  document.documentElement.scrollTop = 1500
  await until(() => !updates())
  equal('godot-view: stops outside the screen', updates(), false)
  document.documentElement.scrollTop = 0
  await until(updates)
  equal('godot-view: starts again', updates(), true)
  scenes.dispose()
  await frames(2)
  equal('godot-view: nothing is left', host.controls.size, 0)
  page.remove()
  return checks
}

/** 16 bit, mono, 8 kHz. */
function silentWave(seconds: number): Uint8Array {
  const size = seconds * 16000
  const view = new DataView(new ArrayBuffer(44 + size))
  const text = (at: number, value: string): void => [...value].forEach((char, index) => view.setUint8(at + index, char.charCodeAt(0)))
  text(0, 'RIFF')
  view.setUint32(4, 36 + size, true)
  text(8, 'WAVEfmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, 1, true)
  view.setUint32(24, 8000, true)
  view.setUint32(28, 16000, true)
  view.setUint16(32, 2, true)
  view.setUint16(34, 16, true)
  text(36, 'data')
  view.setUint32(40, size, true)
  return new Uint8Array(view.buffer)
}
