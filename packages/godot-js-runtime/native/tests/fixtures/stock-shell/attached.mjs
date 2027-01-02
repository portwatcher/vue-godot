import { defineScript } from 'godot-js'
import {
  Button,
  Callable,
  ClassDB,
  FileAccess,
  Input,
  InputEventAction,
  Label,
  Node,
  Object as GodotObject,
  ResourceLoader,
  Timer,
  VBoxContainer,
} from 'godot'

const EDITOR_PLAY_MARKER = 'user://godot-js-runtime-editor-play.log'
const RELOAD_CYCLES = 8

function assertScript(condition, message) {
  if (!condition) {
    throw new Error(`JavaScript script integration failed: ${message}`)
  }
}

class RuntimeShellProbe extends Node {
  speed = 240
  readyCount = 0
  enterTreeCount = 0
  processCount = 0
  physicsProcessCount = 0
  inputCount = 0
  notificationCount = 0
  signalDistance = 0
  jobOrder = []
  busyOrder = []
  jobResults = { children: 0, sorts: 0, updates: 0, freed: 0, handlers: 0 }

  ping(value) {
    return `pong:${String(value)}`
  }

  _enter_tree() {
    this.enterTreeCount += 1
  }

  _notification() {
    this.notificationCount += 1
  }

  _ready() {
    this.readyCount += 1
    assertScript(this instanceof RuntimeShellProbe, 'script class identity')
    assertScript(this instanceof Node, 'generated Godot base identity')
    assertScript(this.enterTreeCount === 1, 'enter-tree callback count')
    assertScript(this.speed === 321, 'serialized exported property value')
    assertScript(this.ping('method') === 'pong:method', 'reflected method')
    const originalProcessMode = this.process_mode
    this.process_mode = originalProcessMode
    assertScript(
      this.process_mode === originalProcessMode,
      'inherited native property write falls through script metadata',
    )

    const propertyContainer = new VBoxContainer()
    for (let index = 0; index < 9; index += 1) {
      const propertyLabel = new Label()
      propertyLabel.set('text', `dynamic label ${String(index)}`)
      propertyContainer.add_child(propertyLabel)
    }
    this.add_child(propertyContainer)
    assertScript(
      propertyContainer.get_child_count() === 9,
      'dynamic Object.set labels enter the live scene tree',
    )

    const ephemeralTimer = this.get_tree().create_timer(0.001)
    ephemeralTimer.timeout.as_promise().then(() => {
      console.log('[godot-js-runtime] PHASE7_EPHEMERAL_SIGNAL PASS')
    })

    const moved = Callable.create((distance) => {
      this.signalDistance = distance
    })
    this.connect('moved', moved)
    this.emit_signal('moved', this.speed)
    assertScript(this.signalDistance === 321, 'reflected script signal')
    this.disconnect('moved', moved)

    this.set_process_input(true)
    this.call_deferred('dispatch_input_probe')
  }

  /** When Promise jobs run: see "Promise jobs" in the README. */
  start_job_probe() {
    const listen = (signal, callback) =>
      signal.connect(
        Callable.create(callback),
        GodotObject.ConnectFlags.CONNECT_ONE_SHOT,
      )
    const later = (callback) => Promise.resolve().then(callback)

    // The jobs of one timer run before the next timer.
    for (const name of ['a', 'b']) {
      listen(this.get_tree().create_timer(0).timeout, () => {
        this.jobOrder.push(name)
        later(() => this.jobOrder.push(`${name}1`)).then(() =>
          this.jobOrder.push(`${name}2`),
        )
      })
    }

    // A job may change the tree, although the signal may not.
    const scene = new Node()
    const child = new Node()
    scene.add_child(child)
    listen(child.ready, () =>
      later(() => {
        scene.add_child(new Node())
        this.jobResults.children = scene.get_child_count()
      }),
    )

    // One update for all signals of one layout, and its new layout is kept.
    const box = new VBoxContainer()
    let updateWaits = false
    let sorts = 0
    listen(box.ready, () => {
      box.sort_children.connect(
        Callable.create(() => {
          this.jobResults.sorts = ++sorts
          if (sorts === 1) later(() => box.queue_sort())
        }),
      )
    })
    for (let index = 0; index < 10; index += 1) {
      const row = new Label()
      row.text = `row ${index}`
      row.resized.connect(
        Callable.create(() => {
          if (sorts > 0 || updateWaits) return
          updateWaits = true
          later(() => {
            updateWaits = false
            this.jobResults.updates += 1
          })
        }),
      )
      box.add_child(row)
    }

    // A job may free the node whose signal made it; the later handlers of
    // that signal still run. After a timer the signal is still being emitted.
    const button = new Button()
    const timer = new Timer()
    timer.one_shot = true
    timer.wait_time = 0.01
    timer.autostart = true
    for (const [signal, free] of [
      [button.pressed, () => button.free()],
      [timer.timeout, () => timer.queue_free()],
    ]) {
      signal.connect(
        Callable.create(() =>
          later(() => {
            free()
            this.jobResults.freed += 1
          }),
        ),
      )
      signal.connect(
        Callable.create(() => {
          this.jobResults.handlers += 1
        }),
      )
    }
    this.add_child(button)
    this.add_child(timer)
    button.call_deferred('emit_signal', 'pressed')

    // Deferred: Godot itself adds the nodes, no JavaScript is on the stack.
    this.call_deferred('add_child', scene)
    this.call_deferred('add_child', box)
  }

  /** See "Work during a long script" in the README. */
  start_busy_probe() {
    const label = new Label()
    this.add_child(label)
    label.hidden.connect(
      Callable.create(() => this.busyOrder.push('signal')),
      GodotObject.ConnectFlags.CONNECT_ONE_SHOT,
    )
    const runtime = ClassDB.instantiate('GodotJavaScriptRuntimeInfo')
    const listeners = [
      new Callable(label, 'hide'),
      new Callable(this, 'busy_tick'),
    ]
    for (const listener of listeners) runtime.add_busy_listener(listener)
    const end = Date.now() + 20
    while (Date.now() < end) for (let i = 0; i < 1000; i += 1);
    for (const listener of listeners) runtime.remove_busy_listener(listener)
    this.busyOrder.push(label.visible ? 'never told' : 'script')
  }

  busy_tick() {
    if (this.busyOrder.at(-1) !== 'method') this.busyOrder.push('method')
  }

  dispatch_input_probe() {
    const input = new InputEventAction()
    input.action = 'ui_accept'
    input.pressed = true
    Input.parse_input_event(input)
    const release = new InputEventAction()
    release.action = 'ui_accept'
    release.pressed = false
    Input.parse_input_event(release)

    const esmProbe = ResourceLoader.load(
      'res://main.mjs',
      'Script',
      ResourceLoader.CacheMode.CACHE_MODE_IGNORE,
    )
    assertScript(esmProbe !== null, 'ES module script resource')
    const commonJsProbe = ResourceLoader.load(
      'res://binding.cjs',
      'Script',
      ResourceLoader.CacheMode.CACHE_MODE_IGNORE,
    )
    assertScript(commonJsProbe !== null, 'CommonJS script resource')
    for (let iteration = 0; iteration < RELOAD_CYCLES; iteration += 1) {
      const loopProbe = ResourceLoader.load(
        'res://loop.mjs',
        'Script',
        ResourceLoader.CacheMode.CACHE_MODE_IGNORE,
      )
      assertScript(loopProbe !== null, `reload resource ${String(iteration)}`)
    }

    console.log(
      '[godot-js-runtime] PHASE4_SCRIPT_READY PASS lifecycle method property signal modules',
    )
    // After the loads: loading a module runs all waiting jobs.
    this.start_job_probe()
    this.start_busy_probe()
  }

  _physics_process() {
    this.physicsProcessCount += 1
  }

  _input(event) {
    if (
      event instanceof InputEventAction &&
      String(event.action) === 'ui_accept'
    ) {
      this.inputCount += 1
    }
  }

  _process() {
    this.processCount += 1
    if (
      this.processCount < 4 ||
      ((this.inputCount === 0 ||
        this.jobResults.sorts < 2 ||
        this.jobResults.freed < 2) &&
        this.processCount < 120)
    ) {
      return
    }
    assertScript(this.readyCount === 1, 'ready callback count')
    assertScript(this.notificationCount > 0, 'notification dispatch')
    assertScript(this.physicsProcessCount > 0, 'physics-process callback')
    if (this.inputCount === 0) {
      this.get_tree().quit(1)
    }
    assertScript(this.inputCount > 0, 'input callback')
    assertScript(
      this.jobOrder.join() === 'a,a1,a2,b,b1,b2',
      `Promise jobs after each callback: ${this.jobOrder.join()}`,
    )
    assertScript(
      this.jobResults.children === 2 &&
        this.jobResults.sorts === 2 &&
        this.jobResults.updates <= 2 &&
        this.jobResults.freed === 2 &&
        this.jobResults.handlers === 2,
      `Promise jobs after the work of the engine: ${JSON.stringify(this.jobResults)}`,
    )
    assertScript(
      this.busyOrder.join() === 'script,signal,method',
      `calls after a long script: ${this.busyOrder.join()}`,
    )
    const marker = FileAccess.open(
      EDITOR_PLAY_MARKER,
      FileAccess.ModeFlags.READ_WRITE,
    )
    const markerFile =
      marker ??
      FileAccess.open(EDITOR_PLAY_MARKER, FileAccess.ModeFlags.WRITE_READ)
    assertScript(markerFile !== null, 'editor play completion marker')
    markerFile.seek_end()
    markerFile.store_line('ready')
    console.log('[godot-js-runtime] PHASE4_LIFECYCLE PASS')
    this.get_tree().quit(0)
  }

  _exit_tree() {
    console.log('[godot-js-runtime] PHASE4_EXIT_TREE PASS')
  }
}

export default defineScript(RuntimeShellProbe, {
  properties: {
    speed: {
      type: 'float',
      default: 240,
      hint: { range: [0, 1000, 1] },
    },
  },
  signals: {
    moved: [{ name: 'distance', type: 'float' }],
  },
  rpc: {
    ping: {
      rpc_mode: 1,
      call_local: true,
      transfer_mode: 2,
      channel: 0,
    },
  },
})
