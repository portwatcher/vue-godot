import { once } from 'node:events'
import * as fs from 'node:fs'
import { createRequire } from 'node:module'
import * as path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import type { DevEnvironment, Plugin, ResolvedConfig, UserConfig, ViteDevServer } from 'vite'
import { assetDataUrl } from './assets.js'
import { crawl, type CrawledModule, EXTERNAL_ID } from './crawl.js'
import { DevOutput, hashOf, stubSource } from './output.js'
import { DEV_FOLDER, type DevManifest } from './protocol.js'

export interface DevServerOptions {
  /** The folder with `package.json`. Default is the current one. */
  cwd?: string
  /** The Vite config of the app, below `cwd`. */
  config?: string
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
type External = string | RegExp

/** How long to wait for the next file of the same save, in milliseconds. */
const QUIET = 8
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
  const external = config.build?.rollupOptions?.external
  const list = Array.isArray(external) ? external : [external]
  return ['godot', ...list.filter((entry): entry is External => typeof entry === 'string' || entry instanceof RegExp)]
}

const isExternal = (externals: readonly External[], source: string): boolean =>
  externals.some((external) => (typeof external === 'string' ? external === source : external.test(source)))

/** The folder with `project.godot`, which is `res://`. */
function projectFolder(from: string): string {
  for (let folder = from; ; folder = path.dirname(folder)) {
    if (fs.existsSync(path.join(folder, 'project.godot'))) return folder
    if (folder === path.dirname(folder)) throw new Error(`No project.godot in ${from} or above it.`)
  }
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
  private since = 0
  private timer: NodeJS.Timeout | undefined
  private running: Promise<void> | null = null
  private state: 'new' | 'following' | 'stopped' = 'new'
  private readonly output: DevOutput
  private readonly environment: DevEnvironment
  private readonly entries: Map<string, string>

  constructor(
    private readonly server: ViteDevServer,
    private readonly onBuild: (build: DevBuild) => void,
  ) {
    const { config } = server
    this.environment = server.environments.client
    const directory = path.resolve(config.root, config.build.outDir)
    const inProject = path.relative(projectFolder(config.root), directory).split(path.sep).join('/')
    const folder = `res://${inProject ? `${inProject}/` : ''}${DEV_FOLDER}`
    this.entries = new Map([...entriesOf(config)].map(([name, file]) => [name, this.urlOf(file)]))
    this.output = new DevOutput(directory, new Map([...this.entries].map(([fileName, entry]) => [fileName, stubSource({ fileName, entry, folder })])), CLIENT_FOLDER)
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
    const inside = path.relative(this.server.config.root, file).split(path.sep).join('/')
    return inside.startsWith('..') || path.isAbsolute(inside) ? `/@fs/${file.split(path.sep).join('/').replace(/^\//, '')}` : `/${inside}`
  }

  /** Reads the sources once the watcher hears of each change, so none can get lost between the two. */
  async start(): Promise<void> {
    const { watcher } = this.server
    // The event comes only once, and nothing but this field says that it is over. With `server.watch: null` there is no field.
    if ((watcher as { _readyEmitted?: boolean })._readyEmitted === false) await once(watcher, 'ready')
    if (this.state !== 'new') return
    this.state = 'following'
    this.changed(0)
  }

  changed(wait = QUIET): void {
    if (this.state !== 'following') return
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
      if (this.state === 'stopped') return
      this.modules = modules
    } catch (problem) {
      if (this.state === 'stopped' || isOutdated(problem)) return this.changed()
      error = describe(problem, config.root)
      // Some editors save a file in two steps.
      if (error !== this.lastError) config.logger.error(`[vue-godot] ${error}`, { timestamp: true, error: problem as Error })
    }
    this.lastError = error
    // Vite answers in another order each time, and that is no change.
    const urls = [...this.modules.keys()].sort()
    const records = Object.fromEntries(urls.map((url) => [url, this.modules.get(url)!.record]))
    const manifest: DevManifest = { build: hashOf(`${Date.now()} ${Math.random()}`), setup, modules: records, error }
    if (this.output.write(manifest, this.modules)) this.onBuild({ manifest, time: performance.now() - since })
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
    this.state = 'stopped'
    clearTimeout(this.timer)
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

function devPlugins(onBuild: (build: DevBuild) => void): DevPlugins {
  let follower: Follower | undefined
  let externals: External[] = []
  let config: ResolvedConfig

  const first: Plugin = {
    name: 'vue-godot:dev',
    enforce: 'pre',
    config: {
      order: 'post',
      handler(user) {
        externals = externalsOf(user)
        const lib = user.build?.lib
        const entry = lib ? (typeof lib.entry === 'string' ? [lib.entry] : Object.values(lib.entry)) : []
        const root = path.resolve(user.root ?? '.')
        const outDir = path.resolve(root, user.build?.outDir ?? 'dist')
        return {
          // Vue has its hot update only in its development code.
          define: { 'process.env.NODE_ENV': '"development"' },
          optimizeDeps: {
            entries: entry.map((file) => path.relative(root, path.resolve(root, file)).split(path.sep).join('/')),
            exclude: externals.filter((external) => typeof external === 'string'),
          },
          server: {
            watch: { ignored: [`${outDir.split(path.sep).join('/')}/**`, '**/.godot/**', '**/addons/**', '**/android/build/**'] },
          },
          environments: { client: { dev: { moduleRunnerTransform: true } } },
        }
      },
    },
    configResolved(resolved) {
      config = resolved
    },
    configureServer(server) {
      const next = new Follower(server, onBuild)
      void follower?.stop()
      follower = next
      return () => void next.start()
    },
    resolveId(source) {
      return isExternal(externals, source) ? EXTERNAL_ID + source : null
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
      handler() {
        if (this.environment.name !== 'client') return
        follower?.changed()
        // Vite already forgot the code of the file. There is no page that it could tell more.
        return []
      },
    },
  }
  return { plugins: [first, last], follower: () => follower }
}

/** Starts Vite for the app and writes its modules for `client/`, now and after each change. Nothing listens on the network. */
export async function startDevServer({ cwd = process.cwd(), config, onBuild }: DevServerOptions = {}): Promise<DevServer> {
  const vite = await loadVite(cwd)
  // For plugins that ask for it. Vite itself would take `production` from the shell.
  process.env.NODE_ENV = 'development'
  let done: () => void = () => {}
  const ready = new Promise<void>((resolve) => (done = resolve))
  const { plugins, follower } = devPlugins((build) => {
    onBuild?.(build)
    done()
  })
  const server = await vite.createServer({
    root: cwd,
    configFile: config && path.resolve(cwd, config),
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
