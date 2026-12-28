import * as fs from 'node:fs'
import { createRequire } from 'node:module'
import * as path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import type { DevEnvironment, Plugin, ResolvedConfig, UserConfig, ViteDevServer } from 'vite'
import { assetDataUrl } from './assets.js'
import { crawl, type CrawledModule, EXTERNAL_ID } from './crawl.js'
import { DevOutput, hashOf, stubSource } from './output.js'
import { slashed } from './paths.js'
import { DEV_FOLDER, type DevManifest } from './protocol.js'

export interface DevServerOptions {
  /** The folder with `package.json`. Default is the current one. */
  cwd?: string
  /** The Vite config of the app, below `cwd`. */
  config: string
  /** Called after each build that the app can read. */
  onBuild?: (build: DevBuild) => void
}

export interface DevBuild {
  manifest: DevManifest
  /** Milliseconds from the first change to the end of the writing. */
  time: number
}

export interface DevServer {
  /** Resolves after the first build. */
  ready: Promise<void>
  close(): Promise<void>
}

/** A plugin can know more about the modules once all of them are there, such as the CSS of the whole page. */
export interface DevPluginApi {
  vueGodotDev?: {
    /** Gets the ids of all modules in the order in which they run. Returns those that Vite has to make again. */
    crawled(order: readonly string[]): string[] | Promise<string[]>
  }
}

type Vite = typeof import('vite')
type External = string | RegExp | ((source: string, importer: string | undefined, isResolved: boolean) => boolean | null | undefined | void)

/** How long to wait for the next file of the same save, in milliseconds. */
const QUIET = 8
/** How often to look for a save that the watcher of Vite did not tell. */
const LOOK = 200
/** How long to wait after a build that could not be written. */
const WRITE_AGAIN = 1_000
const CLIENT_FOLDER = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'client')
const OLDEST_VITE = 6

/** Vite of the app itself, which its plugins belong to. */
async function loadVite(cwd: string): Promise<Vite> {
  let manifest: string
  try {
    manifest = createRequire(path.join(cwd, 'package.json')).resolve('vite/package.json')
  } catch {
    throw new Error('vue-godot dev needs Vite. Run "npm install" first.')
  }
  const { version } = JSON.parse(fs.readFileSync(manifest, 'utf-8')) as { version: string }
  if (Number.parseInt(version) < OLDEST_VITE) {
    throw new Error(`vue-godot dev needs Vite ${OLDEST_VITE} or later, and this project has ${version}. Run "npm install -D vite@latest @vitejs/plugin-vue@latest".`)
  }
  return (await import(pathToFileURL(path.join(path.dirname(manifest), 'dist/node/index.js')).href)) as Vite
}

/** Entry scripts by the name of the file that the scenes use. */
function entriesOf(config: ResolvedConfig): Map<string, string> {
  const { lib } = config.build
  if (!lib) throw new Error('vue-godot dev needs `build.lib` in the Vite config, with the root script of the app as `entry`.')
  const { fileName } = lib
  const named: [string, string][] =
    typeof lib.entry === 'string'
      ? [[path.parse(lib.entry).name, lib.entry]]
      : Array.isArray(lib.entry)
        ? lib.entry.map((file): [string, string] => [path.parse(file).name, file])
        : Object.entries(lib.entry)
  return new Map(
    named.map(([name, file]) => [
      typeof fileName === 'function' ? fileName('cjs', name) : `${typeof fileName === 'string' && named.length === 1 ? fileName : name}.js`,
      path.resolve(config.root, file),
    ]),
  )
}

function externalsOf(config: Pick<UserConfig, 'build'>): External[] {
  // Vite 8 has a new name for the options, and still knows the old one.
  const build = config.build as Record<'rollupOptions' | 'rolldownOptions', { external?: External | External[] } | undefined> | undefined
  return ['godot', ...[build?.rollupOptions, build?.rolldownOptions].flatMap((options) => options?.external ?? [])]
}

const isExternal = (externals: readonly External[], source: string, importer?: string): boolean =>
  externals.some((external) => {
    if (typeof external === 'function') return external(source, importer, false)
    return typeof external === 'string' ? external === source : external.test(source)
  })

/** The folder with `project.godot`, which is `res://`. */
function projectFolder(from: string): string {
  for (let folder = from; ; folder = path.dirname(folder)) {
    if (fs.existsSync(path.join(folder, 'project.godot'))) return folder
    if (folder === path.dirname(folder)) throw new Error(`No project.godot in ${from} or above it.`)
  }
}

interface Layout {
  /** The output folder of a build. */
  directory: string
  /** The folder of the modules, as a `res://` address. */
  folder: string
  /** See `entriesOf`. */
  entries: Map<string, string>
}

/** Throws when the config is not for this command. */
function layoutOf(config: ResolvedConfig): Layout {
  const directory = path.resolve(config.root, config.build.outDir)
  const inProject = slashed(path.relative(projectFolder(config.root), directory))
  if (inProject.startsWith('..') || path.isAbsolute(inProject)) throw new Error(`build.outDir has to be inside the Godot project, and is ${directory}.`)
  return { directory, folder: `res://${inProject ? `${inProject}/` : ''}${DEV_FOLDER}`, entries: entriesOf(config) }
}

/** The text of an error of Vite, with the place in the file. */
function describe(error: unknown, root: string): string {
  const { message, id, loc, frame } = error as { message?: string; id?: string; loc?: { file?: string; line: number; column: number }; frame?: string }
  const file = (loc?.file ?? id)?.replace(/[?#].*$/s, '')
  const place = file && `${path.isAbsolute(file) ? path.relative(root, file) : file}${loc ? `:${loc.line}:${loc.column}` : ''}`
  // Vite writes colours for a terminal.
  return [message ?? String(error), place, frame].filter(Boolean).join('\n').replace(/\u001b\[[\d;]*m/g, '')
}

/** Follows the changes of one Vite server. Vite makes a new one when its config changes. */
class Follower {
  private modules = new Map<string, CrawledModule>()
  private lastError: string | undefined
  private lastProblem: string | undefined
  private since = 0
  private timer: NodeJS.Timeout | undefined
  private running: Promise<void> | null = null
  private isStopped = false
  private readonly startedAt = Date.now()
  private looking: NodeJS.Timeout | undefined
  /** Each source file as it was at the last look. */
  private readonly states = new Map<string, string>()
  private readonly output: DevOutput
  private readonly environment: DevEnvironment
  private readonly entries: Map<string, string>

  constructor(
    private readonly server: ViteDevServer,
    { directory, folder, entries }: Layout,
    private readonly onBuild: (build: DevBuild) => void,
  ) {
    this.environment = server.environments.client
    this.entries = new Map([...entries].map(([name, file]) => [name, this.urlOf(file)]))
    this.output = new DevOutput(directory, new Map([...this.entries].map(([fileName, entry]) => [fileName, stubSource({ fileName, entry, folder })])), CLIENT_FOLDER)
    server.watcher.on('change', (file) => this.isSaved(slashed(file)))
    // What Vite would tell a page, and `hotUpdate` does not hear of.
    const { hot } = this.environment
    const send = hot.send.bind(hot) as (...message: unknown[]) => void
    hot.send = (...message: unknown[]) => {
      send(...message)
      const type = (message[0] as { type?: string } | undefined)?.type
      // `full-reload`: Vite found one more dependency and prepared all of them again, so their addresses are new.
      // `error`: a plugin could not read the changed file, such as Vue with a syntax error in `<script setup>`.
      if (type === 'full-reload' || type === 'error') this.changed()
    }
  }

  /** As in an import of Vite: below the root, or with the whole path. */
  private urlOf(file: string): string {
    const inside = slashed(path.relative(this.server.config.root, file))
    return inside.startsWith('..') || path.isAbsolute(inside) ? `/@fs/${slashed(file).replace(/^\//, '')}` : `/${inside}`
  }

  start(): void {
    if (this.isStopped) return
    this.looking = setInterval(() => this.look(), LOOK)
    this.changed(0)
  }

  /**
   * The watcher of Vite is fast, but it misses saves: while it starts, although it says it is ready, and within
   * 50 milliseconds after another save of the same file, as when a formatter runs after the editor.
   */
  private look(): void {
    for (const file of this.environment.moduleGraph.fileToModulesMap.keys()) {
      if (path.isAbsolute(file) && !file.includes('/node_modules/') && this.isSaved(file)) this.server.watcher.emit('change', file)
    }
  }

  /** Whether the file was saved since the last look at it, or since the start when this is the first one. */
  private isSaved(file: string): boolean {
    let stats: fs.Stats | undefined
    try {
      stats = fs.statSync(file, { throwIfNoEntry: false })
    } catch {
      // Windows, while another program holds the file.
    }
    // An editor can replace a file, and there is none for a moment.
    if (!stats) return false
    const before = this.states.get(file)
    // With the size, because the clock of a file system can stand still between two writes.
    const now = `${stats.mtimeMs} ${stats.size}`
    this.states.set(file, now)
    return before === undefined ? stats.mtimeMs >= this.startedAt : before !== now
  }

  changed(wait = QUIET): void {
    if (this.isStopped) return
    this.since ||= performance.now()
    clearTimeout(this.timer)
    this.timer = setTimeout(() => void this.build(), wait)
  }

  async build(): Promise<void> {
    if (this.running) {
      await this.running
      // What came meanwhile waits for its own turn.
      return this.since ? this.changed() : undefined
    }
    this.running = this.buildNow().finally(() => (this.running = null))
    return this.running
  }

  private async buildNow(): Promise<void> {
    const since = this.since || performance.now()
    this.since = 0
    const { config } = this.server
    const setup = ['/@vite/env']
    let error: string | undefined
    try {
      // Vite hands out a new server before its plugins have started. A second call only waits for the first one.
      await this.environment.pluginContainer.buildStart()
      const { modules } = await this.crawl([...setup, ...this.entries.values()])
      if (this.isStopped) return
      this.modules = modules
    } catch (problem) {
      if (this.isStopped || isOutdated(problem)) return this.changed()
      error = describe(problem, config.root)
      // Some editors save a file in two steps.
      if (error !== this.lastError) config.logger.error(`[vue-godot] ${error}`, { timestamp: true, error: problem as Error })
    }
    this.lastError = error
    // Vite answers in another order each time, and that is no change.
    const urls = [...this.modules.keys()].sort()
    const records = Object.fromEntries(urls.map((url) => [url, this.modules.get(url)!.record]))
    const manifest: DevManifest = { build: hashOf(`${Date.now()} ${Math.random()}`), setup, modules: records, error }
    if (this.write(manifest)) this.onBuild({ manifest, time: performance.now() - since })
  }

  private write(manifest: DevManifest): boolean {
    try {
      const isNew = this.output.write(manifest, this.modules)
      this.lastProblem = undefined
      return isNew
    } catch (problem) {
      // Such as a full disk, or `npm run build` that empties the folder at this moment.
      const text = `[vue-godot] Could not write ${path.join(this.output.directory, DEV_FOLDER)}, and tries again: ${String(problem)}`
      if (text !== this.lastProblem) this.server.config.logger.error(text, { timestamp: true })
      this.lastProblem = text
      this.changed(WRITE_AGAIN)
      return false
    }
  }

  private async crawl(roots: string[]): Promise<Awaited<ReturnType<typeof crawl>>> {
    const { environment } = this
    const again = () => crawl({ environment, roots, folder: path.join(this.output.directory, DEV_FOLDER), before: this.modules })
    let result = await again()
    let isStale = false
    for (const plugin of this.server.config.plugins) {
      const api = plugin.api as DevPluginApi | undefined
      for (const id of (await api?.vueGodotDev?.crawled(result.order)) ?? []) {
        const node = environment.moduleGraph.getModuleById(id)
        if (!node) continue
        environment.moduleGraph.invalidateModule(node)
        isStale = true
      }
    }
    if (isStale) result = await again()
    return result
  }

  async stop(): Promise<void> {
    this.isStopped = true
    clearTimeout(this.timer)
    clearInterval(this.looking)
    await this.running
  }
}

/** Vite answers so while it prepares the dependencies again. The next try gets the new ones. */
const isOutdated = (error: unknown): boolean =>
  ['ERR_OUTDATED_OPTIMIZED_DEP', 'ERR_OPTIMIZE_DEPS_PROCESSING_ERROR', 'ERR_CLOSED_SERVER'].includes(String((error as { code?: string }).code))

interface DevPlugins {
  plugins: Plugin[]
  follower(): Follower | undefined
}

function devPlugins(cwd: string, onBuild: (build: DevBuild) => void): DevPlugins {
  let follower: Follower | undefined
  let externals: External[] = []
  let config: ResolvedConfig
  let layout: Layout

  const first: Plugin = {
    name: 'vue-godot:dev',
    enforce: 'pre',
    config: {
      order: 'post',
      handler(user) {
        externals = externalsOf(user)
        const lib = user.build?.lib
        const entry = lib ? (typeof lib.entry === 'string' ? [lib.entry] : Object.values(lib.entry)) : []
        const root = path.resolve(user.root ?? cwd)
        const outDir = path.resolve(root, user.build?.outDir ?? 'dist')
        return {
          root,
          // The engine draws only pictures that are inside the CSS, and a build puts all of them there.
          build: { assetsInlineLimit: Number.MAX_SAFE_INTEGER },
          // Vue has its hot update only in its development code.
          define: { 'process.env.NODE_ENV': '"development"' },
          optimizeDeps: {
            entries: entry.map((file) => slashed(path.relative(root, path.resolve(root, file)))),
            exclude: externals.filter((external) => typeof external === 'string'),
          },
          server: {
            watch: { ignored: [`${slashed(outDir)}/**`, '**/.godot/**', '**/addons/**', '**/android/build/**'] },
          },
          environments: { client: { dev: { moduleRunnerTransform: true } } },
        }
      },
    },
    configResolved(resolved) {
      config = resolved
      // Here and not with the server: that one would go on watching the files after an error.
      layout = layoutOf(resolved)
    },
    configureServer(server) {
      const next = new Follower(server, layout, onBuild)
      void follower?.stop()
      follower = next
      return () => next.start()
    },
    resolveId(source, importer) {
      return isExternal(externals, source, importer) ? EXTERNAL_ID + source : null
    },
    load(id) {
      if (id.startsWith(EXTERNAL_ID)) return ''
      const [file, query = ''] = id.split('?', 2)
      // A library has its assets inside. `?raw` and the others have their own meaning in Vite.
      const isAsset = query === 'url' || (query === '' && config.assetsInclude(file))
      return isAsset && fs.existsSync(file) ? `export default ${JSON.stringify(assetDataUrl(file))}` : null
    },
  }
  const last: Plugin = {
    name: 'vue-godot:dev-changes',
    hotUpdate: {
      // After the other plugins: Vue notes here what changed.
      order: 'post',
      handler({ modules }) {
        if (this.environment.name !== 'client') return
        // Vite forgot the code of the file itself. The others need the file too, such as a component with types from it.
        for (const module of modules) this.environment.moduleGraph.invalidateModule(module)
        follower?.changed()
        // There is no page that Vite could tell more.
        return []
      },
    },
  }
  return { plugins: [first, last], follower: () => follower }
}

/** Starts Vite for the app and writes its modules for `client/`, now and after each change. Nothing listens on the network. */
export async function startDevServer({ cwd = process.cwd(), config, onBuild }: DevServerOptions): Promise<DevServer> {
  const vite = await loadVite(cwd)
  // For plugins that ask for it. Vite itself would take `production` from the shell.
  process.env.NODE_ENV = 'development'
  let done: () => void = () => {}
  const ready = new Promise<void>((resolve) => (done = resolve))
  const { plugins, follower } = devPlugins(cwd, (build) => {
    onBuild?.(build)
    done()
  })
  const server = await vite.createServer({
    configFile: path.resolve(cwd, config),
    mode: 'development',
    appType: 'custom',
    clearScreen: false,
    server: { middlewareMode: true, ws: false },
    plugins,
  })
  return {
    ready,
    async close() {
      await follower()?.stop()
      await server.close()
    },
  }
}
