import * as path from 'node:path'
import { Script } from 'node:vm'
import type { DevEnvironment, EnvironmentModuleNode, TransformResult } from 'vite'
import { hashOf, moduleFile, type WrittenModule } from './output.js'
import { type DevModule, EXTERNAL_PREFIX, VITE_CLIENT } from './protocol.js'
import { slashed } from './paths.js'

/** The id that the plugin gives to a script that is no part of the app. */
export const EXTERNAL_ID = '\0vue-godot-external:'

/** What Vite writes for that id in an import. */
const EXTERNAL_URL = `/@id/${EXTERNAL_ID.replace('\0', '__x00__')}`
const PARAMETERS = [
  '__vite_ssr_exports__',
  '__vite_ssr_import__',
  '__vite_ssr_dynamic_import__',
  '__vite_ssr_import_meta__',
  '__vite_ssr_exportAll__',
  '__vite_ssr_exportName__',
].join(', ')
const IMPORT = /\b(?:await )?(__vite_ssr_(?:dynamic_)?import__)\(\s*("(?:[^"\\]|\\.)*")/g

/** `?t=` is how Vite asks a browser for a new version, and `?import` how it asks for an asset as a module. */
const cleanUrl = (url: string): string =>
  url
    .replace(/([?&])(?:t=\d{13}|import)(?=&|$)/g, '$1')
    .replace(/([?&])&+/g, '$1')
    .replace(/[?&]$/, '')

const importedUrl = (url: string): string =>
  url.startsWith(EXTERNAL_URL) ? EXTERNAL_PREFIX + url.slice(EXTERNAL_URL.length) : cleanUrl(url)

/** `/@id/` stands before an id that is no address, and `__x00__` for a null byte in it. */
const requestOf = (url: string): string =>
  url.startsWith('/@id/') ? url.slice('/@id/'.length).replace('__x00__', '\0') : url

/**
 * Where a module asks for its `import.meta.hot`, with the address by which Vite heard of the file first. That can be another
 * one than the app has: Tailwind names its files with `\` on Windows, and Vite makes `/@fs/D:\app\Counter.vue` of it.
 */
const HOT_CONTEXT = /(\.createHotContext\)\()"(?:[^"\\]|\\.)*"/

const STATIC_IMPORT = /const (__vite_ssr_import_\d+__) = await __vite_ssr_import__\(("(?:[^"\\]|\\.)*").*?\);/g
/** Where the Vue plugin writes the template of a component. */
const TEMPLATE = /^(?:const _hoisted_\d+ = |(?:export )?function _sfc_render\()/m
/**
 * The Vue plugin marks code that differs only in the template from the code before it. After an error, or when the app missed
 * a version, that is not the code that runs. So the app compares the scripts itself, and the mark makes no new version.
 */
const TEMPLATE_MARK = /^.*(?:const _rerender_only = |"_rerender_only").*\n?/gm
/** With the mark, the callback next to it needs another name for its own variable. */
const MARK_NAMES = /_rerender_only: _rerender_only\d+|_rerender_only\d+/g

/** A hash of all that is not the template of a component. Undefined for other code, or when the Vue plugin writes it in another way. */
function scriptHashOf(code: string): string | undefined {
  const template = code.search(TEMPLATE)
  const end = code.indexOf('_sfc_main.__hmrId')
  if (template < 0 || end < template) return undefined
  // The template has imports too, so the numbers of the others can move.
  const urls = new Map([...code.matchAll(STATIC_IMPORT)].map(([, name, url]) => [name, url]))
  return hashOf((code.slice(0, template) + code.slice(end)).replace(STATIC_IMPORT, '').replace(/__vite_ssr_import_\d+__/g, (name) => urls.get(name) ?? name))
}

export interface CrawledModule extends WrittenModule {
  id: string
  record: DevModule
}

export interface Crawled {
  modules: Map<string, CrawledModule>
  /** The ids in the order in which the modules run. */
  order: string[]
}

export interface CrawlOptions {
  environment: DevEnvironment
  /** Addresses of the first modules, in the order in which they run. */
  roots: readonly string[]
  /** The folder with the manifest. */
  folder: string
  /** The modules of the last build. */
  before: ReadonlyMap<string, CrawledModule>
}

class TopLevelAwaitError extends Error {
  constructor(readonly id: string) {
    super('`await` outside of a function is not possible: a Godot script must be ready at once')
  }
}

function scriptOf(code: string, version: string, file: string, id: string): string {
  const body = code.replace(IMPORT, (_match, name: string, url: string) => `${name}(${JSON.stringify(importedUrl(JSON.parse(url) as string))}`)
  const run = `function (${PARAMETERS}) { "use strict";\n${body}\n}`
  try {
    new Script(`(${run})`)
  } catch (error) {
    if (/\bawait\b/.test(String(error))) throw new TopLevelAwaitError(id)
    throw error
  }
  // A script that throws leaves nothing in the memory of `require`. So the next version can have the same path, which the
  // stack of an error and the source map need.
  return `throw [${JSON.stringify(version)}, ${run}]\n//# sourceMappingURL=${path.posix.basename(file)}.map\n`
}

function mapOf(result: TransformResult, module: EnvironmentModuleNode, target: string): string | null {
  const { map } = result
  if (!map || !('sources' in map) || !map.mappings) return null
  const from = path.dirname(module.file ?? module.url)
  const sources = map.sources.map((source) => slashed(path.relative(path.dirname(target), path.resolve(from, source ?? ''))))
  // One line more: the head of the function.
  return JSON.stringify({ version: 3, sources, names: map.names, mappings: `;${map.mappings}` })
}

/** Asks Vite for every module that the roots reach. Vite answers from its memory for all that did not change. */
export async function crawl({ environment, roots, folder, before }: CrawlOptions): Promise<Crawled> {
  const modules = new Map<string, CrawledModule>()
  const imports = new Map<string, { now: string[]; later: string[] }>()

  const visit = async (url: string): Promise<void> => {
    if (url === VITE_CLIENT || url.startsWith(EXTERNAL_PREFIX) || imports.has(url)) return
    imports.set(url, { now: [], later: [] })
    const request = requestOf(url)
    const result = await environment.transformRequest(request)
    const node = await environment.moduleGraph.getModuleByUrl(request)
    if (!result || !node?.id) throw new Error(`Vite has no code for ${url}`)
    const last = before.get(url)
    // With another address nobody would hear that the module accepts its changes, and the app would open again for each.
    const code = result.code.replace(HOT_CONTEXT, (_match, call: string) => call + JSON.stringify(url))
    const plain = code.replace(TEMPLATE_MARK, '').replace(MARK_NAMES, '_rerender_only')
    const version = hashOf(plain)
    if (last?.record.version === version) {
      modules.set(url, last)
    } else {
      const file = last?.record.file ?? moduleFile(url)
      modules.set(url, {
        id: node.id,
        record: { file, version, script: scriptHashOf(plain) },
        code: scriptOf(code, version, file, node.id),
        map: mapOf(result, node, path.join(folder, file)) ?? '{"version":3,"sources":[],"names":[],"mappings":""}',
      })
    }
    const now = (result.deps ?? []).map(importedUrl)
    const later = (result.dynamicDeps ?? []).map(importedUrl)
    imports.set(url, { now, later })
    await Promise.all([...now, ...later].map(visit))
  }
  await Promise.all(roots.map(visit))

  const order: string[] = []
  const seen = new Set<string>()
  const lazy: string[] = []
  const walk = (url: string): void => {
    const module = modules.get(url)
    if (!module || seen.has(url)) return
    seen.add(url)
    const { now, later } = imports.get(url)!
    now.forEach(walk)
    lazy.push(...later)
    order.push(module.id)
  }
  roots.forEach(walk)
  for (let url = lazy.shift(); url !== undefined; url = lazy.shift()) walk(url)
  return { modules, order }
}
