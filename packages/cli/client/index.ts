/**
 * The part of `vue-godot dev` inside the app: loads its modules, follows the changes, and opens the app again when a
 * change cannot go into the running one. `dist/app.js` calls `open`. A build has nothing of this.
 */
import {
  Callable,
  Engine,
  FileAccess,
  type GodotVariant,
  instance_from_id,
  is_instance_valid,
  Node,
  type Object as GodotObject,
  OS,
  ResourceLoader,
  SceneTree,
  Script as GodotScript,
  Time,
  type Window,
} from 'godot'
import type { DevManifest, DevModule } from './manifest'
import { type Exports, Modules, type Plan, type Run, type Script } from './modules'
import { ErrorPanel } from './panel'
import { VueApps } from './vue'

declare const require: (path: string) => unknown
declare const console: Record<'log' | 'warn' | 'error', (...values: unknown[]) => void>

/** The engine lives longer than the JavaScript of the app. */
const memory = Engine as unknown as Pick<GodotObject, 'has_meta' | 'get_meta' | 'set_meta' | 'remove_meta'>

export interface OpenOptions {
  /** The folder of the manifest, such as `res://dist/dev`. */
  folder: string
  /** The script that called. */
  script: string
  /** The address of its module. */
  entry: string
}

/** What the code before a restart leaves for the code after it. */
interface Handover {
  /** Ids of the nodes whose scripts start again. */
  nodes: string[]
  /** Where the router was. */
  address?: string
  /** The code that worked, for a build that does not. */
  last?: { manifest: DevManifest; sources: Record<string, [version: string, code: string]> }
  /** This build did not work: `last` runs, and `error` says why. */
  failed?: { build: string; error: string }
}

interface Mounted {
  node: Node
  /** The children that the scene gave it. */
  children: Set<string>
}

const META = 'vue_godot_dev'
/** Milliseconds between two looks for a new build. */
const LOOK_EVERY = 45
/** Frames after new code in which an error counts as an error of that code. */
const TRIAL_FRAMES = 2
/** How often to ask for a build that is just being written. */
const MOST_READS = 200

const textOf = (path: string): string => String(FileAccess.get_file_as_string(path))
const idOf = (node: Node): string => String(node.get_instance_id())
const describe = (error: unknown): string => (error instanceof Error ? `${error.name}: ${error.message}\n${error.stack ?? ''}` : String(error)).trimEnd()

/** Whether a method comes from the app and not from the engine. */
const isScripted = (method: unknown): method is (...args: unknown[]) => unknown =>
  typeof method === 'function' && !/\{\s*\[native code\]\s*\}\s*$/.test(Function.prototype.toString.call(method))

/** The files on the disk are of a newer build than the manifest that asked for them. */
class NewerBuildError extends Error {}

class Session {
  private readonly isEditor = Boolean(Engine.is_editor_hint())
  private readonly apps = new VueApps()
  private readonly panel = new ErrorPanel(() => this.root())
  private readonly handover: Handover | null
  private readonly mounted = new Map<string, Mounted>()
  /** Nodes that the app put beside its scene. */
  private readonly loose = new Map<string, Node>()
  private modules: Modules
  /** The last build that this session knows. */
  private build: string
  private lookedAt = 0
  /** The app did not take the last code well. Only a new start brings it into a known state. */
  private isBroken = false
  private isLeaving = false
  /** The code of the app did not load, so an empty script stands for it. */
  private isEmpty = false
  /** The error on the panel. */
  private told: string | null = null
  private trial: { frames: number; done: (errors: unknown[]) => void } | null = null

  constructor(private readonly options: OpenOptions) {
    this.handover = this.takeHandover()
    const last = this.handover?.failed && this.handover.last
    const manifest = last ? last.manifest : this.readManifest()
    this.build = last ? this.handover!.failed!.build : manifest.build
    this.modules = this.createModules(manifest)
    if (this.isEditor) return
    if (this.handover?.address) giveAddress(this.handover.address)
    // Deferred: an autoload can run this before there is a tree.
    new Callable(() => this.follow()).call_deferred()
  }

  // ---------------------------------------------------------------- loading
  private takeHandover(): Handover | null {
    if (this.isEditor || !memory.has_meta(META)) return null
    const handover = JSON.parse(String(memory.get_meta(META))) as Handover
    memory.remove_meta(META)
    return handover
  }

  private readManifest(): DevManifest {
    return JSON.parse(textOf(`${this.options.folder}/manifest.json`)) as DevManifest
  }

  private createModules(manifest: DevManifest): Modules {
    const sources = this.handover?.failed && this.handover.last?.sources
    return new Modules(manifest, {
      base: 'res:/',
      external: (name) => require(name) as Exports,
      read: (url, module) => {
        const source = sources?.[url]
        return source && source[0] === module.version ? { version: source[0], run: (0, eval)(`(${source[1]})`) as Run } : readScript(module)
      },
    })
  }

  open(entry: string): Exports {
    for (let reads = 0; ; reads++) {
      try {
        // A build that never compiled has no modules at all.
        if (!this.modules.manifest.modules[entry]) throw new Error(this.modules.manifest.error ?? `The build has no module ${entry}`)
        for (const url of this.modules.manifest.setup) this.modules.load(url)
        const exports = this.modules.load(entry)
        if (this.isEditor) return exports
        if (this.modules.manifest.error) this.tell(this.modules.manifest.error)
        return withStart(exports, this)
      } catch (error) {
        if (error instanceof NewerBuildError && reads < MOST_READS) {
          OS.delay_msec(5)
          const manifest = this.readManifest()
          this.build = manifest.build
          this.modules = this.createModules(manifest)
          continue
        }
        if (this.isEditor) throw error
        this.isEmpty = true
        this.failed([error])
        // The node keeps a script that works, so it can start again with the next code.
        return withStart({ default: class extends Node { override _ready(): void {} } }, this)
      }
    }
  }

  // --------------------------------------------------------------- following
  private tree(): SceneTree | null {
    const loop: unknown = Engine.get_main_loop()
    return loop instanceof SceneTree ? loop : null
  }

  private root(): Window | null {
    return (this.tree()?.root as Window | undefined) ?? null
  }

  private follow(): void {
    const tree = this.tree()
    if (!tree) return
    tree.process_frame.connect(new Callable(() => this.frame()))
    // The engine calls this inside `add_child`, so the stack says who added the node.
    this.root()?.child_entered_tree.connect(
      new Callable((value: unknown) => {
        const node = value as Node
        if (new Error().stack?.includes(`${this.options.folder}/modules/`)) this.loose.set(idOf(node), node)
      }),
    )
    if (!this.handover) return
    if (this.handover.failed) this.tell(this.handover.failed.error)
    this.start(this.handover.nodes)
  }

  private frame(): void {
    if (this.isLeaving) return
    if (this.trial) return --this.trial.frames > 0 ? undefined : this.endTrial()
    const now = Number(Time.get_ticks_msec())
    if (now - this.lookedAt < LOOK_EVERY) return
    this.lookedAt = now
    const file = `${this.options.folder}/build.txt`
    // It is away for a moment while `vue-godot dev` starts again.
    if (!FileAccess.file_exists(file)) return
    const build = textOf(file)
    if (build === '' || build === this.build) return
    const manifest = this.readManifest()
    this.build = manifest.build
    this.take(manifest)
  }

  /** Runs `code` and then watches the app for a moment. */
  private attempt(code: () => void, done: (errors: unknown[]) => void): void {
    this.apps.catchErrors()
    const errors: unknown[] = []
    try {
      code()
    } catch (error) {
      errors.push(error)
    }
    const trial = { frames: TRIAL_FRAMES, done: (later: unknown[]) => done([...errors, ...later]) }
    this.trial = trial
    // Vue has drawn by then, and the engine has not: code that throws never comes on the screen.
    void Promise.resolve().then(() => {
      if (this.trial === trial && (errors.length || this.apps.hasErrors)) this.endTrial()
    })
  }

  private endTrial(): void {
    const { trial } = this
    this.trial = null
    trial?.done(this.apps.release())
  }

  private take(manifest: DevManifest): void {
    // The old code goes on.
    if (manifest.error) return this.tell(manifest.error)
    // Also when nothing of it runs yet: code that threw is not among the modules.
    if (this.isBroken) return this.restart(manifest, 'the app had an error')
    const plan = this.modules.plan(manifest)
    if (plan.changed.length === 0) {
      this.modules.manifest = manifest
      this.modules.prune()
      return this.untell()
    }
    if (!plan.reason) this.modules.emit('vite:beforeUpdate', { type: 'update', updates: [] })
    this.update(plan, manifest, plan.changed)
  }

  private update(plan: Plan, manifest: DevManifest, changed: string[]): void {
    if (plan.reason) return this.restart(manifest, plan.reason)
    let update
    try {
      update = this.modules.prepare(plan, manifest)
    } catch (error) {
      if (error instanceof NewerBuildError) this.build = ''
      else this.tell(describe(error))
      return
    }
    this.attempt(update.apply, (errors) => {
      if (errors.length === 0) {
        const refused = this.modules.refusedPlan()
        if (refused) return this.update(refused, manifest, changed)
        this.modules.prune()
        this.untell()
        console.log(`[vue-godot] updated ${changed.map(shortName).join(', ')}`)
        this.modules.emit('vite:afterUpdate', { type: 'update', updates: [] })
        return
      }
      const error = describe(errors[0])
      this.attempt(update.undo, (more) => {
        this.tell(error)
        this.isBroken = more.length > 0
      })
    })
  }

  private tell(error: string): void {
    if (error === this.told) return
    this.told = error
    this.panel.show(error)
    console.error(`[vue-godot] ${error}`)
  }

  private untell(): void {
    this.told = null
    this.panel.hide()
  }

  /** Code of a new start threw: back to the code before it, or wait for the next save. */
  private failed(errors: unknown[]): void {
    const error = describe(errors[0])
    const { handover } = this
    if (handover?.last && !handover.failed) {
      const nodes = [...new Set([...handover.nodes, ...this.mounted.keys()])]
      // Not now: the engine still loads the script that threw.
      this.isLeaving = true
      new Callable(() => this.leave({ ...handover, nodes, failed: { build: this.build, error } })).call_deferred()
      return
    }
    this.isBroken = true
    this.tell(error)
  }

  // ------------------------------------------------------------- a new start
  /** Every node with a script of the app goes through this when it is ready. */
  ready(node: Node, start: () => unknown): unknown {
    for (const [id, { node: old }] of this.mounted) if (!is_instance_valid(old)) this.mounted.delete(id)
    this.mounted.set(idOf(node), { node, children: new Set(childrenOf(node).map(idOf)) })
    try {
      return start()
    } catch (error) {
      this.isBroken = true
      this.told = describe(error)
      this.panel.show(this.told)
      throw error
    }
  }

  /** After a restart the engine does not call `_ready`: the nodes were ready all the time. */
  private start(nodes: readonly string[]): void {
    if (this.isLeaving) return
    this.attempt(
      () => {
        for (const id of nodes) {
          const node: unknown = instance_from_id(BigInt(id))
          if (!(node instanceof Node) || !is_instance_valid(node as GodotVariant)) continue
          if (isScripted(node._enter_tree)) node._enter_tree()
          if (isScripted(node._ready)) node._ready()
        }
      },
      (errors) => {
        if (errors.length) return this.failed(errors)
        if (this.isEmpty) return
        this.isBroken = false
        if (!this.handover?.failed && !this.modules.manifest.error) this.untell()
      },
    )
  }

  private restart(manifest: DevManifest, reason: string): void {
    console.log(`[vue-godot] opens the app again: ${reason}`)
    this.modules.emit('vite:beforeFullReload', { type: 'full-reload' })
    const sources = Object.fromEntries(Object.entries(this.modules.sources(manifest)).map(([url, { version, run }]) => [url, [version, run.toString()] as [string, string]]))
    const nodes = [...this.mounted].filter(([, { node }]) => is_instance_valid(node) && node.is_inside_tree()).map(([id]) => id)
    this.leave({ nodes, address: currentAddress(), last: this.isBroken ? undefined : { manifest: this.modules.manifest, sources } })
  }

  private leave(handover: Handover): void {
    this.isLeaving = true
    const report = (error: unknown): void => console.error('[vue-godot] The old code had an error at its end.', error)
    for (const { node } of this.mounted.values()) {
      if (!is_instance_valid(node) || !node.is_inside_tree() || !isScripted(node._exit_tree)) continue
      try {
        node._exit_tree()
      } catch (error) {
        report(error)
      }
    }
    this.apps.unmountAll(report)
    for (const { node, children } of this.mounted.values()) {
      if (!is_instance_valid(node)) continue
      for (const child of childrenOf(node)) if (!children.has(idOf(child)) && !child.owner) free(child)
    }
    for (const node of this.loose.values()) if (is_instance_valid(node)) free(node)
    this.panel.hide()
    memory.set_meta(META, JSON.stringify(handover))
    const script = ResourceLoader.load(this.options.script)
    if (script instanceof GodotScript) script.reload(true)
  }
}

function readScript({ file, version }: DevModule): Script {
  try {
    require(`../${file}`)
  } catch (thrown) {
    // The file throws its code on purpose: see `scriptOf` in `src/dev/crawl.ts`.
    if (!Array.isArray(thrown)) throw thrown
    const [found, run] = thrown as [string, Run]
    if (found !== version) throw new NewerBuildError(file)
    return { version, run }
  }
  throw new Error(`${file} is no module of vue-godot dev`)
}

/** The exports with a class that tells the session when a node starts. */
function withStart(exports: Exports, session: Session): Exports {
  const { default: script } = exports as { default?: { prototype?: Node } }
  const prototype = script?.prototype
  if (typeof script !== 'function' || !prototype || !isScripted(prototype._ready)) return exports
  const ready = prototype._ready
  Object.defineProperty(prototype, '_ready', {
    configurable: true,
    writable: true,
    value(this: Node) {
      return session.ready(this, () => ready.call(this))
    },
  })
  return exports
}

const childrenOf = (node: Node): Node[] => Array.from({ length: Number(node.get_child_count()) }, (_, index) => node.get_child(index))
const shortName = (url: string): string => url.replace(/\?.*$/, '').replace(/^.*\//, '')

function free(node: Node): void {
  node.get_parent()?.remove_child(node)
  node.queue_free()
}

const currentAddress = (): string | undefined => {
  const { location, history } = globalThis as { location?: { href?: unknown }; history?: unknown }
  return history && typeof location?.href === 'string' ? location.href : undefined
}

/** The history that the app installs begins at this address, before a router reads it. */
function giveAddress(address: string): void {
  Object.defineProperty(globalThis, 'history', {
    configurable: true,
    get: () => undefined,
    set(value: { replaceState?(state: unknown, title: string, url: string): void }) {
      Object.defineProperty(globalThis, 'history', { configurable: true, enumerable: true, writable: true, value })
      try {
        value.replaceState?.(null, '', address)
      } catch (error) {
        console.warn('[vue-godot] The address of the router did not come back.', error)
      }
    },
  })
}

let session: Session | undefined

export function open(options: OpenOptions): Exports {
  session ??= new Session(options)
  return session.open(options.entry)
}
