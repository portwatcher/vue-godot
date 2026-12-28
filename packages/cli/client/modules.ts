/**
 * The modules of the app and their hot updates, with the rules of Vite's own client: a changed module goes up through
 * the modules that import it until one of them accepts it. Knows nothing of Godot, so `npm test` runs it in Node.js.
 */
import type { DevManifest, DevModule } from './manifest'

export type Exports = Record<string, unknown>
export type Run = (
  exports: Exports,
  load: (url: string) => Exports,
  loadLater: (url: string) => Promise<Exports>,
  meta: Record<string, unknown>,
  exportAll: (from: Exports) => void,
  exportName: (name: string, get: () => unknown) => void,
) => void

export interface Script {
  version: string
  run: Run
}

type Accept = { deps: string[]; done: (modules: (Exports | undefined)[]) => void }
type Listener = (data: never) => void

interface Module {
  url: string
  version: string
  scriptHash: string | undefined
  /** For a way back to this code after the file has a newer one. */
  script: Script
  exports: Exports
  importers: Set<string>
  imports: Set<string>
  acceptsSelf: boolean
  accepts: Accept[]
  disposers: ((data: Exports) => void)[]
  pruners: ((data: Exports) => void)[]
  listeners: [string, Listener][]
}

/** What one build changes in the modules that run. */
export interface Plan {
  /** Modules whose code changed. */
  changed: string[]
  /** Modules that run again: the changed ones and those between them and the ones that accept them. */
  again: Set<string>
  /** `accepted` runs again, and `by` gets it. They are the same for a component. */
  updates: { by: string; accepted: string }[]
  /** Modules that run already and that these updates have to get: see `refusedPlan`. */
  renewed: ReadonlySet<string>
  /** Why the page has to open again. */
  reason?: string
}

export interface Update {
  /** Runs the callbacks that show the new code. */
  apply(): void
  /** Puts the old code back and shows it again. */
  undo(): void
}

export interface ModulesOptions {
  /** Reads the script of a module that is not external. */
  read: (url: string, module: DevModule) => Script
  /** `require` of the app. */
  external: (name: string) => Exports
  /** `import.meta.url` begins with it. */
  base: string
}

const EXTERNAL = 'external:'
const CLIENT = '/@vite/client'
/** A module sends this when only a new start of the app helps. */
const REOPEN = 'vue-godot:reopen'

declare const console: { error(...values: unknown[]): void }

/** The object that `import.meta.hot` is. */
export interface HotContext {
  readonly data: Exports
  accept(...args: unknown[]): void
  acceptExports(names: unknown, done?: (module: Exports | undefined) => void): void
  dispose(done: (data: Exports) => void): void
  prune(done: (data: Exports) => void): void
  decline(): void
  invalidate(message?: string): void
  on(event: string, listener: Listener): void
  off(event: string, listener: Listener): void
  send(event: string, message?: unknown): void
}

export class Modules {
  private readonly modules = new Map<string, Module>()
  private readonly data = new Map<string, Exports>()
  /** Modules that said during an update that they cannot take it. */
  private refused: string[] = []
  /** Those of them that the modules above them know of already. */
  private readonly answered = new Set<string>()
  private reopens: string | undefined
  private readonly client: Exports

  constructor(
    public manifest: DevManifest,
    private readonly options: ModulesOptions,
  ) {
    this.client = {
      createHotContext: (url: string) => this.hotContext(url),
      // Vite asks for these two when a page takes its CSS from modules. Here it does not.
      updateStyle() {},
      removeStyle() {},
      injectQuery: (url: string) => url,
    }
  }

  // ----------------------------------------------------------------- loading
  load(url: string, importer?: string): Exports {
    if (url.startsWith(EXTERNAL)) return this.options.external(url.slice(EXTERNAL.length))
    if (url === CLIENT) return this.client
    const known = this.modules.get(url)
    if (importer) this.modules.get(importer)?.imports.add(url)
    if (known) {
      if (importer) known.importers.add(importer)
      return known.exports
    }
    const entry = this.manifest.modules[url]
    if (!entry) throw new Error(`No module ${url} in this build`)
    return this.run(url, this.options.read(url, entry), importer ? [importer] : [])
  }

  private run(url: string, script: Script, importers: Iterable<string>): Exports {
    const exports: Exports = {}
    const module: Module = {
      url,
      version: script.version,
      scriptHash: this.manifest.modules[url]?.script,
      script,
      exports,
      importers: new Set(importers),
      imports: new Set(),
      acceptsSelf: false,
      accepts: [],
      disposers: [],
      pruners: [],
      listeners: [],
    }
    this.modules.set(url, module)
    const exportName = (name: string, get: () => unknown): void => void Object.defineProperty(exports, name, { enumerable: true, configurable: true, get })
    try {
      script.run(
        exports,
        (from) => this.load(from, url),
        // Its code runs later, as in a browser.
        (from) => Promise.resolve().then(() => this.load(from, url)),
        { url: this.options.base + url },
        (from) => {
          for (const name of Object.keys(from)) if (name !== 'default' && !(name in exports)) exportName(name, () => from[name])
        },
        exportName,
      )
    } catch (error) {
      // The next import tries again.
      this.modules.delete(url)
      throw error
    }
    return exports
  }

  // --------------------------------------------------------------- hot update
  private hotContext(url: string): HotContext {
    const own = (): Module | undefined => this.modules.get(url)
    const accept = (deps: string[], done: Accept['done']): void => void own()?.accepts.push({ deps, done })
    const acceptSelf = (done?: (module: Exports | undefined) => void): void => {
      const module = own()
      if (!module) return
      module.acceptsSelf = true
      if (done) accept([url], ([updated]) => done(updated))
    }
    if (!this.data.has(url)) this.data.set(url, {})
    // Each version of a module begins without the callbacks of the last one: `run` made a new record for it.
    return {
      data: this.data.get(url)!,
      accept: (...args) => {
        const [first, second] = args as [unknown, ((modules: unknown) => void) | undefined]
        if (typeof first === 'function' || first === undefined) acceptSelf(first as never)
        else if (typeof first === 'string') accept([first], ([updated]) => second?.(updated))
        else if (Array.isArray(first)) accept(first as string[], (updated) => second?.(updated))
      },
      acceptExports: (_names, done) => acceptSelf(done),
      dispose: (done) => void own()?.disposers.push(done),
      prune: (done) => void own()?.pruners.push(done),
      decline() {},
      invalidate: () => void this.refused.push(url),
      on: (event, listener) => void own()?.listeners.push([event, listener]),
      off: (event, listener) => {
        const module = own()
        if (module) module.listeners = module.listeners.filter(([name, known]) => name !== event || known !== listener)
      },
      // There is no way back to the server.
      send: (event, message) => {
        if (event === REOPEN) this.reopens = String(message)
      },
    }
  }

  /** Tells the modules about an event of Vite, such as `vite:beforeUpdate`. */
  emit(event: string, data: unknown): void {
    for (const { listeners } of this.modules.values()) {
      for (const [name, listener] of [...listeners]) {
        if (name !== event) continue
        try {
          listener(data as never)
        } catch (error) {
          console.error(`[vue-godot] A listener of ${event} had an error.`, error)
        }
      }
    }
  }

  private boundaries(starts: Iterable<string>, plan: Plan): string | undefined {
    const seen = new Set<string>()
    const visit = (url: string): string | undefined => {
      if (seen.has(url)) return undefined
      seen.add(url)
      const module = this.modules.get(url)
      if (!module) return undefined
      plan.again.add(url)
      if (module.acceptsSelf) {
        plan.updates.push({ by: url, accepted: url })
        return undefined
      }
      if (module.importers.size === 0) return `nothing accepts a change of ${url}`
      for (const importer of module.importers) {
        if (this.modules.get(importer)?.accepts.some(({ deps }) => deps.includes(url))) {
          plan.updates.push({ by: importer, accepted: url })
          continue
        }
        const reason = visit(importer)
        if (reason) return reason
      }
      return undefined
    }
    for (const start of starts) {
      const reason = visit(start)
      if (reason) return reason
    }
    return undefined
  }

  /** What a manifest changes. Modules that nothing imported yet are new for the app anyway. */
  plan(manifest: DevManifest): Plan {
    this.refused = []
    this.reopens = undefined
    this.answered.clear()
    const changed = [...this.modules.values()].filter(({ url, version }) => (manifest.modules[url] ?? { version }).version !== version).map(({ url }) => url)
    return this.planFor(changed)
  }

  private planFor(changed: string[]): Plan {
    return this.planFrom(changed, { changed, again: new Set(), updates: [], renewed: new Set() })
  }

  private planFrom(starts: Iterable<string>, plan: Plan): Plan {
    plan.reason ??= this.boundaries(starts, plan)
    plan.updates = plan.updates.filter(({ by, accepted }, index) => plan.updates.findIndex((other) => other.by === by && other.accepted === accepted) === index)
    return plan
  }

  /** The code of all modules that a manifest changes or no longer has. */
  sources(manifest: DevManifest): Record<string, Script> {
    return Object.fromEntries([...this.modules].filter(([url, { version }]) => manifest.modules[url]?.version !== version).map(([url, { script }]) => [url, script]))
  }

  /**
   * Runs the new code of a plan. When it throws, the old modules are there again and the error goes to the caller. The app
   * shows nothing of it before `apply`.
   */
  prepare(plan: Plan, manifest: DevManifest): Update {
    const before = new Map([...plan.again].map((url) => [url, this.modules.get(url)!]))
    const oldManifest = this.manifest
    // Vue keeps the state of a component when only its template is new. Code that it imports counts as a part of its script.
    const onlyDraws = (url: string): boolean => {
      const old = before.get(url)
      const script = manifest.modules[url]?.script
      return !!old && script !== undefined && script === old.scriptHash && ![...old.imports].some((from) => before.has(from) || plan.renewed.has(from))
    }
    // Vue changes a component in place, so the way back needs the parts of the old one.
    const old = new Map([...before].map(([url, { exports }]) => [url, withCopies(exports)]))
    const scripts = new Map<string, Script>()
    // First all files: nothing has changed yet when one of them is not there.
    for (const url of plan.again) {
      const entry = manifest.modules[url]
      if (entry) scripts.set(url, entry.version === before.get(url)!.version ? before.get(url)!.script : this.options.read(url, entry))
    }

    const callbacks = plan.updates.map(({ by, accepted }) => ({
      accepted,
      done: (this.modules.get(by)?.accepts ?? []).filter(({ deps }) => deps.includes(accepted)),
    }))
    const outside = new Map([...before].map(([url, { importers }]) => [url, [...importers].filter((importer) => !before.has(importer))]))
    const restore = (): void => {
      this.manifest = oldManifest
      for (const url of plan.again) this.modules.delete(url)
      for (const [url, module] of before) {
        this.modules.set(url, module)
        for (const from of module.imports) this.modules.get(from)?.importers.add(url)
      }
    }
    for (const [url, { disposers }] of before) {
      for (const dispose of disposers) dispose(this.data.get(url) ?? {})
    }
    this.manifest = manifest
    for (const url of plan.again) this.modules.delete(url)
    const fresh = new Map<string, Exports>()
    const rerun = (url: string): Exports => {
      const known = this.modules.get(url)
      if (known) return known.exports
      const script = scripts.get(url)
      return script ? this.run(url, script, []) : this.load(url)
    }
    const { read } = this.options
    try {
      this.options.read = (url, entry) => scripts.get(url) ?? read(url, entry)
      for (const { accepted } of callbacks) fresh.set(accepted, rerun(accepted))
      for (const [url, importers] of outside) for (const importer of importers) this.modules.get(url)?.importers.add(importer)
      for (const [url, { imports }] of before) {
        const now = this.modules.get(url)?.imports
        for (const from of imports) if (!now?.has(from)) this.modules.get(from)?.importers.delete(url)
      }
    } catch (error) {
      restore()
      throw error
    } finally {
      this.options.read = read
    }

    const show = (from: Map<string, Exports>): void => {
      for (const { accepted, done } of callbacks) {
        const updated = { ...from.get(accepted), _rerender_only: onlyDraws(accepted) }
        for (const { deps, done: callback } of done) callback(deps.map((dep) => (dep === accepted ? updated : undefined)))
      }
    }
    return {
      apply: () => show(fresh),
      undo: () => {
        restore()
        show(old)
      },
    }
  }

  /** The plan for the modules that called `invalidate()` during an update: those that import them get the change. */
  refusedPlan(): Plan | null {
    // As in Vite, a module that says it again for the same change is not heard.
    const changed = [...new Set(this.refused)].filter((url) => !this.answered.has(url))
    const reason = this.reopens
    this.refused = []
    this.reopens = undefined
    if (!changed.length && !reason) return null
    const plan: Plan = { changed, again: new Set(), updates: [], renewed: new Set(changed), reason }
    for (const url of changed) {
      this.answered.add(url)
      const importers = this.modules.get(url)?.importers ?? new Set()
      if (!importers.size) plan.reason ??= `nothing accepts a change of ${url}`
      this.planFrom(importers, plan)
    }
    return plan
  }

  /** Forgets modules that the app no longer imports. */
  prune(): void {
    for (const [url, { pruners, imports }] of [...this.modules]) {
      if (this.manifest.modules[url]) continue
      for (const prune of pruners) prune(this.data.get(url) ?? {})
      for (const from of imports) this.modules.get(from)?.importers.delete(url)
      this.modules.delete(url)
      this.data.delete(url)
    }
  }
}

/** The exports with a copy of each component. */
function withCopies(exports: Exports): Exports {
  const copy: Exports = {}
  for (const name of Object.keys(exports)) {
    const value = exports[name]
    copy[name] = typeof value === 'object' && value !== null && '__hmrId' in value ? { ...value } : value
  }
  return copy
}
