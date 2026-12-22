// Automation for the headless smoke and the macOS real-window proof.
// User arguments (after `--`):
//   --smoke              run the engine checks, print VGD_DEMO_SMOKE {json}, quit
//   --status=<path>      write the demo state as JSON every 200 ms
//   --commands=<path>    poll a JSON command file ({ "seq": n, "cmd": "...", "args": [...] })
import {
  activateApp,
  createFileSecureStorageAdapter,
  createPkceChallenge,
  getDesktopFeatureStatuses,
  getDeviceNameInfo,
  getLaunchAtLoginStatus,
  installDesktop,
  isTraySupported,
  nativeDesktop,
  registeredGlobalHotkeyCount,
  startLoopbackRedirectReceiver,
  createTrayIcon,
} from '@vue-godot/desktop'
import { base64UrlEncode } from '@vue-godot/browser'
import { packedStringArrayToStrings } from '@vue-godot/device'
import {
  Callable,
  DirAccess,
  DisplayServer,
  Engine,
  FileAccess,
  Geometry2D,
  OS,
  RenderingServer,
  SceneTree,
  StandardMaterial3D,
  Time,
  Vector2,
  Vector3,
} from 'godot'
import { convexHull, createHitRegion, createPerspectiveProjector } from '@vue-godot/desktop'
import type { HitShape } from '@vue-godot/desktop'
import { createBoneChain } from './character'
import { runKeyboardFocusSmoke } from './keyboard-smoke'
import { actions, demo, handles, log } from './store'

function argument(name: string): string | null {
  for (const value of packedStringArrayToStrings(OS.get_cmdline_user_args())) {
    const text = String(value)
    if (text === `--${name}`) return ''
    if (text.startsWith(`--${name}=`)) return text.slice(name.length + 3)
  }
  return null
}

function quit(code: number): void {
  const tree: unknown = Engine.get_main_loop()
  if (tree instanceof SceneTree) tree.quit(code)
}

function writeFile(path: string, text: string): void {
  const file = FileAccess.open(path, FileAccess.ModeFlags.WRITE)
  if (!file) return
  file.store_string(text)
  file.close()
}

function hex(buffer: ArrayBuffer): string {
  return Array.from(new Uint8Array(buffer), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

async function runSmoke(): Promise<void> {
  const checks: Record<string, unknown> = {}
  const failures: string[] = []
  const expect = (name: string, ok: boolean, detail: unknown) => {
    checks[name] = detail
    if (!ok) failures.push(name)
  }
  // Crypto on Godot HashingContext and Crypto.
  const abc = hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode('abc')))
  expect('sha256', abc === 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad', abc)
  const million = hex(await crypto.subtle.digest('SHA-256', new Uint8Array(1_000_000).fill(0x61)))
  expect('sha256-million-a', million === 'cdc76e5c9914fb9281a1c7e284d73e67f1809a48a497200e046d39ccc7112cd0', million)
  const pkce = createPkceChallenge('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk')
  expect('pkce-rfc7636', pkce === 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM', pkce)
  const uuid = crypto.randomUUID()
  expect('uuid', /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(uuid), uuid)
  const random = base64UrlEncode(crypto.getRandomValues(new Uint8Array(32)))
  expect('random-bytes', random.length === 43, random.length)

  // Loopback receiver against local test requests (fetch → TCPServer, same process).
  const receiver = await startLoopbackRedirectReceiver({ timeoutMs: 15_000 })
  const missing = await fetch(`http://127.0.0.1:${receiver.port}/other`)
  expect('loopback-404', missing.status === 404, missing.status)
  const posted = await fetch(`${receiver.redirectUri}?code=x`, { method: 'POST', body: 'x' })
  expect('loopback-405', posted.status === 405, posted.status)
  const page = await fetch(`${receiver.redirectUri}?code=smoke-code&state=smoke-state`)
  const html = await page.text()
  const result = await receiver.wait()
  expect('loopback-200', page.status === 200 && html.includes('Signed in'), page.status)
  expect('loopback-params', result.params['code'] === 'smoke-code' && result.params['state'] === 'smoke-state', result.params)
  expect('loopback-port', receiver.port > 0 && receiver.redirectUri === `http://127.0.0.1:${receiver.port}/callback`, receiver.redirectUri)

  // Native add-on and device integration.
  checks['native'] = { available: nativeDesktop.isAvailable(), version: nativeDesktop.version(), platform: nativeDesktop.platform() }
  if (OS.has_feature('macos')) {
    expect('native-loaded', nativeDesktop.isAvailable(), checks['native'])
    // CI runners have no unlocked login keychain (same switch as smoke:native).
    if (OS.get_environment('VGD_SMOKE_SKIP_KEYCHAIN') === '1') checks['keychain'] = 'skipped'
    else expect('keychain', await actions.keychainRoundTrip(), demo.keychain)
    const deviceName = getDeviceNameInfo()
    expect('device-name', deviceName.name.length > 0 && deviceName.source === 'computer-name', { length: deviceName.name.length, source: deviceName.source })
  }
  // The file-backed secure storage on Godot's own FileAccess, in a throwaway
  // directory of this app's user data: modes 0700/0600, a widened file
  // narrowed again at the next read, no temporary file left, removal.
  {
    const directory = `${OS.get_user_data_dir()}/vgd-secure-storage-smoke`
    const file = `${directory}/smoke.json`
    const unixModes = !OS.has_feature('windows')
    const modeOf = (target: string) => Number(FileAccess.get_unix_permissions(target)) & 0o777
    const storage = createFileSecureStorageAdapter('smoke', { directory })
    let detail: Record<string, unknown> = {}
    let ok = false
    try {
      await storage.setItem('token', 'smoke-value')
      const read = await storage.getItem('token')
      const directoryMode = modeOf(directory)
      const fileMode = modeOf(file)
      if (unixModes) FileAccess.set_unix_permissions(file, 0o644 as FileAccess.UnixPermissionFlags)
      const again = await storage.getItem('token')
      const repairedMode = modeOf(file)
      const temporaryLeft = FileAccess.file_exists(`${file}.tmp`)
      await storage.removeItem('token')
      const after = await storage.getItem('token')
      detail = { directoryMode: directoryMode.toString(8), fileMode: fileMode.toString(8), repairedMode: repairedMode.toString(8), temporaryLeft, removed: after === null }
      ok =
        read === 'smoke-value' &&
        again === 'smoke-value' &&
        after === null &&
        !temporaryLeft &&
        !FileAccess.file_exists(file) &&
        (!unixModes || (directoryMode === 0o700 && fileMode === 0o600 && repairedMode === 0o600))
    } catch (error) {
      detail = { error: String(error) }
    } finally {
      DirAccess.remove_absolute(`${file}.tmp`)
      DirAccess.remove_absolute(file)
      DirAccess.remove_absolute(directory)
    }
    expect('file-secure-storage', ok, detail)
  }
  const statuses = getDesktopFeatureStatuses()
  checks['statuses'] = Object.fromEntries(Object.entries(statuses).map(([name, status]) => [name, status.state]))
  expect('install-idempotent', installDesktop() === installDesktop(), true)
  let trayError = ''
  if (!isTraySupported()) {
    try {
      createTrayIcon({ icon: 'res://icon.svg' })
    } catch (error) {
      trayError = (error as { code?: string }).code ?? String(error)
    }
    expect('tray-typed-error', trayError === 'unsupported-platform', trayError)
  }
  expect('pet-window', handles.pet !== null, handles.pet ? handles.pet.getFrame() : null)
  // godot-js-runtime accepts a StandardMaterial3D for material_override (typed BaseMaterial3D | ShaderMaterial).
  const meshes = handles.character?.meshes ?? []
  const withMaterial = meshes.filter((mesh) => mesh.material_override instanceof StandardMaterial3D).length
  expect('material-override', meshes.length > 0 && withMaterial === meshes.length, { meshes: meshes.length, withMaterial })
  checks['launchAtLogin'] = getLaunchAtLoginStatus()
  const tree: unknown = Engine.get_main_loop()
  const keyboardSmoke =
    tree instanceof SceneTree
      ? await runKeyboardFocusSmoke(tree)
      : { ok: false, failures: ['no-scene-tree'], details: {} }
  expect('keyboard-focus-godot', keyboardSmoke.ok, keyboardSmoke)
  const report = { ok: failures.length === 0, failures, checks }
  console.log(`VGD_DEMO_SMOKE ${JSON.stringify(report)}`)
  if (report.ok) console.log('[desktop-demo] smoke passed')
  quit(report.ok ? 0 : 1)
}

function windowState(key: 'pet' | 'main') {
  const win = handles[key]
  if (!win) return null
  const handle = win.id >= 0 ? Number(win.node.get_window_id()) : -1
  const region = key === 'pet' ? handles.hitRegion() : null
  return {
    id: win.id,
    visible: win.visible,
    frame: win.getFrame(),
    positionPx: [Number(win.node.position.x), Number(win.node.position.y)],
    sizePx: [Number(win.node.size.x), Number(win.node.size.y)],
    contentScale: win.node.content_scale_factor,
    borderless: win.node.borderless,
    transparentBg: win.node.transparent_bg,
    // The window list's kCGWindowNumber: the proof finds the window by it.
    windowNumber: win.handle ? nativeDesktop.getWindowNumber(win.handle) : 0,
    transparentFlag: win.node.transparent,
    unfocusable: win.node.unfocusable,
    keyboardActive: win.keyboard.active,
    polygon: region ? region.polygon.map((point) => [Math.round(point.x), Math.round(point.y)]) : [],
    stats: region ? { ...region.stats } : null,
    windowId: handle,
  }
}

let capture: Record<string, unknown> | null = null
let measure: Record<string, unknown> | null = null

function captureWindow(path: string): void {
  const win = handles.pet
  const image = win?.node.get_texture()?.get_image()
  if (!image) {
    capture = { error: 'no image' }
    return
  }
  image.save_png(path)
  const width = Number(image.get_width())
  const height = Number(image.get_height())
  let transparent = 0
  let opaque = 0
  let samples = 0
  // The character stays clear of the window's edges: an 8 px border strip is
  // background only, so its highest alpha is the background's alpha.
  const border = 8
  let borderMaxAlpha = 0
  for (let y = 0; y < height; y += 2) {
    for (let x = 0; x < width; x += 2) {
      const alpha = image.get_pixel(x, y).a
      const onBorder = x < border || y < border || x >= width - border || y >= height - border
      if (onBorder) borderMaxAlpha = Math.max(borderMaxAlpha, alpha)
      if (x % 4 !== 0 || y % 4 !== 0) continue
      if (alpha <= 0.01) transparent++
      else if (alpha >= 0.99) opaque++
      samples++
    }
  }
  const corners = [
    [0, 0],
    [width - 1, 0],
    [0, height - 1],
    [width - 1, height - 1],
  ].map(([x, y]) => image.get_pixel(x, y).a)
  capture = { path, width, height, transparent: transparent / samples, opaque: opaque / samples, borderMaxAlpha, corners }
}

function startMeasure(outline: 'skeleton' | 'aabb' | 'chain' | 'none', seconds: number): void {
  const region = () => handles.hitRegion()
  actions.setOutline(outline)
  const before = region()?.stats
  const start = { updates: before?.updates ?? 0, skipped: before?.skipped ?? 0, total: before?.totalCostUs ?? 0 }
  const startedAt = Date.now()
  measure = { outline, running: true }
  const tree: unknown = Engine.get_main_loop()
  if (!(tree instanceof SceneTree)) return
  const timer = tree.create_timer(seconds, true)
  timer.timeout.connect(() => {
    const stats = region()?.stats
    const computations = (stats?.updates ?? 0) + (stats?.skipped ?? 0) - start.updates - start.skipped
    measure = {
      outline,
      running: false,
      seconds: (Date.now() - startedAt) / 1000,
      computations,
      pushed: (stats?.updates ?? 0) - start.updates,
      averageUs: computations > 0 ? ((stats?.totalCostUs ?? 0) - start.total) / computations : 0,
      maxUs: stats?.maxCostUs ?? 0,
      vertices: stats?.vertices ?? 0,
      bones: outline === 'chain' ? 50 : outline === 'skeleton' ? handles.character?.skeleton.get_bone_count() : 0,
    }
  })
}

async function runCommand(cmd: string, args: unknown[]): Promise<void> {
  const on = args[0] === true || args[0] === 'on'
  switch (cmd) {
    case 'show-pet':
      return actions.setPetVisible(true)
    case 'hide-pet':
      return actions.setPetVisible(false)
    case 'show-main':
      return actions.showMain()
    case 'activate':
      // As an app does after a sign-in redirect or when its main window opens.
      activateApp()
      return
    case 'hide-main':
      demo.mainVisible = false
      return
    case 'accessory':
      return actions.setAccessory(on)
    case 'all-spaces':
      return actions.setAllSpaces(on)
    case 'hotkey':
      return actions.setHotkey(on)
    case 'outline':
      return actions.setOutline(String(args[0]) as 'skeleton' | 'aabb' | 'chain' | 'none')
    case 'sign-in':
      // The harness plays the browser: it reads signIn.authorizeUrl and sends the GET.
      handles.openBrowser = () => undefined
      return actions.signIn()
    case 'keychain':
      await actions.keychainRoundTrip()
      return
    case 'launch-at-login':
      return actions.setLaunchAtLogin(on)
    case 'capture':
      return captureWindow(String(args[0]))
    case 'measure':
      return startMeasure(String(args[0]) as 'skeleton' | 'aabb' | 'chain' | 'none', Number(args[1] ?? 10))
    case 'fps':
      Engine.max_fps = Number(args[0] ?? 30)
      return
    case 'app-nap':
      // Measurement only: 'off' lets macOS App Nap throttle the app again.
      nativeDesktop.setAppNapSuppressed(on)
      return
    case 'quit':
      return actions.quit()
    default:
      log(`unknown command ${cmd}`)
  }
}

function runBench(): void {
  const pet = handles.pet
  const character = handles.character
  if (!pet || !character) {
    console.log('VGD_BENCH no pet')
    quit(1)
    return
  }
  const chain = createBoneChain(50)
  character.root.add_child(chain)
  const time = (label: string, count: number, fn: () => void) => {
    const start = Number(Time.get_ticks_usec())
    for (let i = 0; i < count; i++) fn()
    const per = (Number(Time.get_ticks_usec()) - start) / count
    console.log(`VGD_BENCH ${label}: ${per.toFixed(1)} us`)
  }
  const camera = character.camera
  const v = new Vector3(0.1, 1, 0)
  time('unproject x100', 20, () => { for (let i = 0; i < 100; i++) camera.unproject_position(v) })
  time('bone pose x50', 20, () => { for (let i = 0; i < 50; i++) chain.get_bone_global_pose(i) })
  const circle = (cx: number) => Array.from({ length: 20 }, (_, i) => new Vector2(cx + Math.cos(i / 3.18) * 10, 100 + Math.sin(i / 3.18) * 10))
  const a = circle(100)
  const b = circle(110)
  time('merge 20+20 x50', 10, () => { for (let i = 0; i < 50; i++) Geometry2D.merge_polygons(a, b) })
  time('offset 20 x50', 10, () => { for (let i = 0; i < 50; i++) Geometry2D.offset_polygon(a, 4, 1) })
  const merged = Geometry2D.merge_polygons(a, b)
  time('readback merged', 50, () => { const p = merged[0]; for (let i = 0; i < p.size(); i++) p[i].x })
  const pts = a.map((q) => ({ x: q.x, y: q.y }))
  time('hull js 40 pts x50', 10, () => { for (let i = 0; i < 50; i++) convexHull([...pts, ...pts]) })
  {
    // The JS projector against Camera3D.unproject_position on the 50-bone chain.
    const region = createHitRegion(pet, { hz: 1 })
    region.setShapes([{ kind: 'skeleton', camera, skeleton: chain, radius: 0.04 }])
    region.update()
    let maxError = 0
    const global = chain.global_transform
    for (let bone = 0; bone < 50; bone++) {
      const local = chain.get_bone_global_pose(bone).origin
      const b = global.basis
      const world = new Vector3(
        b.x.x * local.x + b.y.x * local.y + b.z.x * local.z + global.origin.x,
        b.x.y * local.x + b.y.y * local.y + b.z.y * local.z + global.origin.y,
        b.x.z * local.x + b.y.z * local.y + b.z.z * local.z + global.origin.z,
      )
      const engine = camera.unproject_position(world)
      const t = camera.get_camera_transform()
      const projector = createPerspectiveProjector({
        transform: { xx: t.basis.x.x, xy: t.basis.x.y, xz: t.basis.x.z, yx: t.basis.y.x, yy: t.basis.y.y, yz: t.basis.y.z, zx: t.basis.z.x, zy: t.basis.z.y, zz: t.basis.z.z, ox: t.origin.x, oy: t.origin.y, oz: t.origin.z },
        fovDegrees: camera.fov,
        keepWidth: Number(camera.keep_aspect) === 0,
        near: camera.near,
        width: camera.get_viewport().get_visible_rect().size.x,
        height: camera.get_viewport().get_visible_rect().size.y,
      })
      const js = projector.project({ x: world.x, y: world.y, z: world.z })
      if (js) maxError = Math.max(maxError, Math.hypot(js.x - engine.x, js.y - engine.y))
    }
    console.log(`VGD_BENCH projector max error vs unproject_position: ${maxError.toFixed(4)} px`)
    region.dispose()
  }
  for (const [label, shapes] of [
    ['region skeleton14', [{ kind: 'skeleton', camera, skeleton: character.skeleton, radius: 0.08 }]],
    ['region chain50', [{ kind: 'skeleton', camera, skeleton: chain, radius: 0.04 }]],
    ['region chain50 pad2', [{ kind: 'skeleton', camera, skeleton: chain, radius: 0.04, paddingPt: 2 }]],
    ['region aabb', [{ kind: 'aabb', camera, aabb: () => character.worldBounds() }]],
  ] as Array<[string, HitShape[]]>) {
    const region = createHitRegion(pet, { hz: 1 })
    region.setShapes(shapes)
    time(label, 10, () => { region.invalidate(); region.update() })
    console.log(`VGD_BENCH ${label} vertices=${region.stats.vertices} pieces=${region.stats.pieces} stages=${JSON.stringify(region.stats.stagesUs)}`)
    region.dispose()
  }
  quit(0)
}

export function startAutomation(): () => void {
  if (argument('bench') !== null) {
    const tree: unknown = Engine.get_main_loop()
    if (tree instanceof SceneTree) tree.create_timer(1.0).timeout.connect(new Callable(Callable.create(runBench)))
    return () => undefined
  }
  if (argument('smoke') !== null) {
    void runSmoke().catch((error) => {
      console.error(`VGD_DEMO_SMOKE ${JSON.stringify({ ok: false, failures: ['exception'], error: String(error) })}`)
      quit(1)
    })
    return () => undefined
  }
  const statusPath = argument('status')
  const commandsPath = argument('commands')
  const stops: Array<() => void> = []
  if (statusPath) {
    const id = setInterval(() => {
      const started = Number(Time.get_ticks_usec())
      const status = {
        pid: OS.get_process_id(),
        ticksMs: Date.now(),
        petVisible: demo.petVisible,
        mainVisible: demo.mainVisible,
        accessory: demo.accessory,
        allSpaces: demo.allSpaces,
        outline: demo.outline,
        hotkeyEnabled: demo.hotkeyEnabled,
        hotkeyPresses: demo.hotkeyPresses,
        hotkeyDown: demo.hotkeyDown,
        hotkeysRegistered: registeredGlobalHotkeyCount(),
        keyboardActive: demo.keyboardActive,
        lastSubmitted: demo.lastSubmitted,
        chat: handles.chatField
          ? {
              text: handles.chatField.text,
              editing: handles.chatField.is_editing(),
              focused: handles.chatField.has_focus(),
              ime: String(DisplayServer.ime_get_text()),
            }
          : null,
        bubble: demo.bubble,
        signIn: demo.signIn,
        keychain: demo.keychain,
        launchAtLogin: getLaunchAtLoginStatus(),
        native: nativeDesktop.isAvailable()
          ? {
              version: nativeDesktop.version(),
              policy: nativeDesktop.getActivationPolicy(),
              appActive: nativeDesktop.isAppActive(),
              appNapSuppressed: nativeDesktop.isAppNapSuppressed(),
              launch: nativeDesktop.launchInfo(),
              petAllSpaces: handles.pet ? nativeDesktop.getWindowAllSpaces(petHandle()) : false,
              petOnScreen: handles.pet ? nativeDesktop.isWindowOnScreen(petHandle()) : false,
              petOnActiveSpace: handles.pet ? nativeDesktop.isWindowOnActiveSpace(petHandle()) : false,
              petNonactivating: handles.pet ? nativeDesktop.isWindowNonactivating(petHandle()) : false,
              petAppearance: handles.pet ? nativeDesktop.getWindowAppearance(petHandle()) : null,
              petPlacement: handles.pet ? nativeDesktop.getWindowSpacePlacement(petHandle()) : null,
            }
          : null,
        pet: windowState('pet'),
        main: windowState('main'),
        fps: Engine.get_frames_per_second(),
        maxFps: Engine.max_fps,
        renderLoop: RenderingServer.render_loop_enabled,
        capture,
        measure,
        log: demo.log,
        // What building this status cost on the main thread (it must stay small).
        statusCostMs: (Number(Time.get_ticks_usec()) - started) / 1000,
      }
      writeFile(statusPath, JSON.stringify(status))
    }, 200)
    stops.push(() => clearInterval(id))
  }
  if (commandsPath) {
    let lastSeq = 0
    const id = setInterval(() => {
      if (!FileAccess.file_exists(commandsPath)) return
      try {
        const command = JSON.parse(FileAccess.get_file_as_string(commandsPath)) as { seq: number; cmd: string; args?: unknown[] }
        if (command.seq <= lastSeq) return
        lastSeq = command.seq
        log(`command ${command.cmd}`)
        void runCommand(command.cmd, command.args ?? [])
      } catch {
        // Half-written file: read it again next time.
      }
    }, 100)
    stops.push(() => clearInterval(id))
  }
  return () => stops.forEach((stop) => stop())
}

function petHandle(): number {
  return handles.pet?.handle ?? 0
}
