// What only the engine has, or what a headless Chrome cannot show: lists, Back, the picture loader, transitions, 3D.
import { AudioServer, BoxMesh, Camera3D, Color, DirAccess, FileAccess, Image, MeshInstance3D, Node3D, PackedByteArray, Performance, StandardMaterial3D, SubViewport, Time, type Texture2D, type Viewport, Vector3 } from 'godot'
import { createApp, h, ref, Teleport, Transition, type VNode } from 'vue'
import type { Document } from '../src/document'
import type { GodotViewElement, HTMLAudioElement, HTMLDialogElement, HTMLFormElement, HTMLElement, HTMLImageElement, HTMLInputElement, HTMLSelectElement } from '../src/index'
import { createAudioLoader, createImageLoader, SceneView } from '../src/godot'
import { hummingPlayer } from './humming'
import { silentWave } from './sounds'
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
  const [ownFile, oldPicture] = ['save-1.dat', `${'a'.repeat(64)}-1-1`].map((name) => `${folder}/${name}`)
  DirAccess.make_dir_recursive_absolute(folder)
  for (const file of [ownFile, oldPicture]) FileAccess.open(file, FileAccess.ModeFlags.WRITE)!.close()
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
  await frames(2)
  const place = big.getBoundingClientRect()
  const middle = viewport.get_texture().get_image().get_pixel(Math.round(place.x + 48), Math.round(place.y + 64))
  checks.push({ name: 'img: the picture is on the screen', passed: middle.r < 0.8, found: `${middle.r.toFixed(2)} ${middle.g.toFixed(2)} ${middle.b.toFixed(2)}` })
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
  // A picture that is drawn at less than half of its size has jagged edges.
  const vector = (size: number): string => `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}"><circle cx="${size / 2}" cy="${size / 2}" r="${size / 2}"/></svg>`)}`
  const widths = async (src: string, ...sizes: number[]): Promise<number[]> => {
    const found: number[] = []
    for (const size of sizes) {
      const [image] = (await show(`<img style="width:${size}px" src="${src}">`)) as [HTMLImageElement]
      await until(() => image.complete)
      found.push((host.textures.get(image._id) as Texture2D | undefined)?.get_width() ?? 0)
    }
    return found
  }
  equal('img: large, small and large again', await widths(vector(1024), 300, 28, 300), [512, 32, 512])
  equal('img: a small vector picture that grows', await widths(vector(24), 24, 300), [24, 384])
  const blob = URL.createObjectURL(new Blob([decodeURIComponent(vector(1024).split(',')[1])]))
  const before = await widths(blob, 300)
  URL.revokeObjectURL(blob)
  equal('img: large, then small, when the address is gone', [...before, ...(await widths(blob, 28))], [512, 512])
  equal('img: large, then small, from the disk', await widths(`${address}/big-1536x2048.png`, 200, 40), [384, 48])
  equal('img: large, then small, without a second download', await widths(`${address}/fresh-400x400.png`, 200, 40), [200, 200])

  const named = { directory: folder, identify: (url: string) => url.replace(/\?sign=\d+$/, ''), defaultMaxAge: 60 }
  document.platform = { loadImage: createImageLoader(named) }
  const plain = (sign: number): string => `${address}/plain-400x400.png?sign=${sign}`
  const withSign = async (sign: number): Promise<Texture2D | undefined> => {
    const [image] = (await show(`<img style="width:200px" src="${plain(sign)}">`)) as [HTMLImageElement]
    await until(() => image.complete)
    return host.textures.get(image._id) as Texture2D | undefined
  }
  const first = await withSign(1)
  equal('img: another signature, the same picture from memory', [first?.get_width(), (await withSign(2)) === first], [200, true])
  document.platform = { loadImage: createImageLoader(named) }
  equal('img: another signature, the same file from the disk', await widths(plain(3), 200, 40), [200, 50])

  // A gray shape on clear black, as most icons have it. Its edge is in the middle of a pixel of the small picture.
  const edge = Image.create(64, 64, false, Image.Format.FORMAT_RGBA8)
  for (let y = 0; y < 64; y++) for (let x = 0; x < 31; x++) edge.set_pixel(x, y, new Color(0.8, 0.8, 0.8, 1))
  edge.save_png(`${folder}/edge.png`)
  const icon = await createImageLoader({ directory: folder })(`${folder}/edge.png`, () => ({ width: 16, height: 16 }))
  const small = (icon.texture as Texture2D).get_image()
  const line = Array.from({ length: small.get_width() }, (_, x) => small.get_pixel(x, 8))
  equal('img: no dark line at the edge of an icon', [line.length, line.some(({ a }) => a > 0 && a < 1), line.filter(({ a, r }) => a > 0 && r < 0.75).length], [16, true, 0])
  equal('img: the main colour is not the one of clear pixels', icon.color, [204, 204, 204])
  icon.release()

  equal('pictures: the cache removes its old file, not a file of the app', [FileAccess.file_exists(ownFile), FileAccess.file_exists(oldPicture)], [true, false])

  // The sizes of Chrome with the reset of Tailwind, where a picture is a block. The engine draws no icon.
  const missing = `src="${address}/pageGone.png" alt="gone"`
  const [row] = await show(`<div><span>gone</span>${['', 'width="100" height="50"', 'style="display:inline"', 'style="display:inline-block;width:100px;height:50px"'].map((more) => `<img ${missing} ${more}>`).join('')}</div>`)
  const [span, ...gone] = row.children as HTMLElement[]
  await until(() => (gone as HTMLImageElement[]).every((entry) => entry.complete))
  await frames(2)
  equal('img: the alt text of a missing picture', gone.map((entry) => [entry.offsetWidth, entry.offsetHeight]), [[380, 24], [100, 50], [span.offsetWidth, 24], [100, 50]])

  // ------------------------------------------------------- 50 page changes
  const loader = createImageLoader({ directory: folder, maxBytes: 1 << 20 })
  document.platform = { loadImage: loader }
  const number = ref(0)
  const place50 = document.createElement('div')
  page.replaceChildren(place50)
  const pages = createApp(() => h('section', { key: number.value }, [
    ...Array.from({ length: 4 }, (_, index) => h('img', { class: 'h-32 w-24', src: `${address}/page${number.value}x${index}-300x400.png`, onClick: () => undefined })),
    h('input', { value: 'text' }),
    h(Teleport, { to: 'body' }, h('dialog', { onVnodeMounted: ({ el }: VNode) => (el as unknown as HTMLDialogElement).showModal() }, [h('button', 'Close')])),
  ]))
  pages.mount(place50 as never)
  const loadedAll = (): boolean => (place50.querySelectorAll('img') as HTMLImageElement[]).every((entry) => entry.complete && entry.naturalWidth > 0)
  await until(loadedAll)
  await frames(3)
  const objects = (): number => Number(Performance.get_monitor(Performance.Monitor.OBJECT_COUNT))
  const resources = (): number => Number(Performance.get_monitor(Performance.Monitor.OBJECT_NODE_COUNT))
  const [nodesBefore, objectsBefore, own] = [resources(), objects(), document._bridge.size]
  for (number.value = 1; number.value < 50; number.value++) {
    await frames(2)
    await until(loadedAll)
  }
  await frames(5)
  equal('50 page changes: nodes of the DOM and of Godot', [document._bridge.size, resources()], [own, nodesBefore])
  less('50 page changes: decoded pictures in memory, MiB', loader.bytes / (1 << 20), 1.3)
  equal('50 page changes: pictures of the page, dialogs', [document._images.size, document._bridge.layers.length], [4, 1])
  // The runtime collects garbage when it is idle. 400 changes leave no more objects than 50 do.
  await frames(60)
  less('50 page changes: more objects of Godot', objects() - objectsBefore, 40)
  pages.unmount()

  // ---------------------------------------- focus after a dialog, composition
  const [opener, , modal] = await show('<button class="btn">Open</button><input class="input" value="field"><dialog class="modal"><div class="modal-box"><input class="input"><button class="btn">Close</button></div></dialog>')
  const dialog = modal as HTMLDialogElement
  const focusLog: string[] = []
  opener.focus()
  for (const type of ['focusin', 'focusout']) document.addEventListener(type, (event) => focusLog.push(`${type} ${(event.target as HTMLElement).localName}`))
  dialog.addEventListener('close', () => focusLog.push('close'))
  dialog.showModal()
  await frames(2)
  const inside = document.activeElement
  dialog.close()
  await until(() => focusLog.includes('close'))
  equal('focus: into the dialog and back to its opener', [inside.localName, document.activeElement === opener, focusLog], ['input', true, ['focusout button', 'focusin input', 'focusout input', 'focusin button', 'close']])
  dialog.showModal()
  opener.remove()
  document.handleBack()
  await frames(3)
  equal('focus: the opener is gone', document.activeElement.localName, 'body')

  // The rule of Chrome, for each scroller: a hidden field goes to the middle, one that is cut moves as little as it can.
  const wide = '<input style="display:block;height:40px;width:200px;box-sizing:border-box">'
  const gap = (height: number): string => `<div style="height:${height}px"></div>`
  const scroller = (height: number, content: string): string => `<div style="height:${height}px;overflow:auto">${content}${gap(3000)}</div>`
  const scrolled: number[][] = []
  for (const [content, from] of [
    [gap(2000) + wide, 0], [gap(2000) + wide, 2500], [gap(380) + wide, 0], [gap(360) + wide, 0], [gap(2000) + wide, 2020],
    [gap(1500) + scroller(300, gap(800) + wide), 0], [gap(50) + scroller(300, gap(800) + wide), 0], [gap(1500) + scroller(300, gap(100) + wide), 0],
  ] as const) {
    const [outer] = await show(scroller(400, content))
    document.documentElement.scrollTop = 0
    outer.scrollTop = from
    ;(outer.querySelector('input') as HTMLElement).focus()
    await frames(2)
    scrolled.push([outer.scrollTop, ...(outer.querySelectorAll('div') as HTMLElement[]).filter((entry) => entry.scrollTop).map((entry) => entry.scrollTop)].map(Math.round))
  }
  equal('focus: where a scroller stops', scrolled, [[1820], [1820], [20], [0], [2000], [1450, 670], [0, 670], [1420]])

  // Chrome with the same page and a view of the same height: it scrolls as little as it can.
  const [longForm] = await show('<form><div style="height:2000px"></div><input required style="display:block;height:40px"><div style="height:3000px"></div></form>')
  const top = longForm.getBoundingClientRect().y + document.documentElement.scrollTop
  ;(longForm as HTMLFormElement).requestSubmit()
  await frames(2)
  equal('focus: an invalid field comes to the edge of the view', [document.activeElement.localName, Math.round(document.documentElement.scrollTop - top)], ['input', 2040 - innerHeight])

  // ---------------------------------------------- computed values, transitions
  const [styled] = await show('<div class="w-1/2 p-4 text-sm" style="--gap: 3px; color: rgb(1 2 3)">x</div>')
  const style = document._window.getComputedStyle(styled)
  equal('getComputedStyle', ['width', 'padding-left', 'color', '--gap'].map((name) => style.getPropertyValue(name)), [`${styled.offsetWidth}px`, '16px', 'rgb(1, 2, 3)', '3px'])
  const events: string[] = []
  for (const type of ['transitionrun', 'transitionstart', 'transitionend']) styled.addEventListener(type, (event) => events.push(`${type} ${(event as unknown as { propertyName: string }).propertyName}`))
  styled.className += ' transition-opacity duration-200 ease-linear'
  await frames(2)
  styled.style.setProperty('opacity', '0')
  const seen: number[] = []
  await until(() => {
    seen.push(Number(document._window.getComputedStyle(styled).getPropertyValue('opacity')))
    return events.includes('transitionend opacity')
  })
  equal('transition: events in order', events, ['transitionrun opacity', 'transitionstart opacity', 'transitionend opacity'])
  equal('transition: values in between', [seen.some((value) => value > 0.1 && value < 0.9), document._window.getComputedStyle(styled).getPropertyValue('opacity')], [true, '0'])

  const shown = ref(true)
  const target = document.createElement('div')
  page.replaceChildren(target)
  const app = createApp(() => h(Transition, { enterActiveClass: 'transition-opacity duration-200', leaveActiveClass: 'transition-opacity duration-200', enterFromClass: 'opacity-0', leaveToClass: 'opacity-0' }, () => (shown.value ? h('p', 'Text') : null)))
  app.mount(target as never)
  await frames(3)
  const left = Number(Time.get_ticks_usec())
  shown.value = false
  await until(() => !target.querySelector('p'))
  const leaving = (Number(Time.get_ticks_usec()) - left) / 1000
  checks.push({ name: '<Transition> without :duration waits for the engine, ms', passed: leaving > 180 && leaving < 400, found: leaving.toFixed(0) })
  app.unmount()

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
  for (let count = 0; count < 20; count++) {
    const click = document.createElement('audio') as HTMLAudioElement
    click.src = tone
    await click.play()
    click.playbackRate = 8
    await until(() => click.ended)
  }
  await frames(3)
  equal('audio: 20 forgotten sounds leave no player', viewport.get_child_count(), players)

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
  const player = hummingPlayer()
  scene.add_child(player)
  const loudness = (): number => AudioServer.get_bus_peak_volume_left_db(0, 0)
  const controls = host.control.get_child_count()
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
  await until(() => loudness() > -60)
  equal('godot-view: a sound in the scene is heard', loudness() > -60, true)
  equal('godot-view: renders while it is visible', updates(), true)
  document.documentElement.scrollTop = 1500
  await until(() => !updates())
  equal('godot-view: stops outside the screen', updates(), false)
  await until(() => loudness() < -60)
  equal('godot-view: its sound stops there too', loudness() < -60, true)
  document.documentElement.scrollTop = 0
  await until(updates)
  equal('godot-view: starts again', updates(), true)
  scenes.dispose()
  await frames(2)
  equal('godot-view: nothing is left', host.control.get_child_count(), controls)
  page.remove()
  return checks
}
