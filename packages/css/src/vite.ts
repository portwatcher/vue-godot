/**
 * Compiles the CSS of an app while Vite builds it, after Tailwind, Sass and the scoped styles of Vue. `virtual:vue-godot-css`
 * has the CSS that the app imports, and `./page.css?table` the one of a single file. Both export a function that loads the
 * tables into a `SurfaceHost`.
 */
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import type { Plugin } from 'vite'
import { compileCss } from './compiler/index.js'

const APP_STYLES = 'virtual:vue-godot-css'
const APP_ID = `\0${APP_STYLES}`
const USER_AGENT_ID = '\0vue-godot-css-user-agent'
/** One CSS file. The id ends with `.js`, because Vite takes every id with `.css` at its end for CSS. */
const FILE_ID = /^\0vue-godot-css-table:(.*)\.js$/s
const TABLE_QUERY = /\?table$/
const CSS_FILE = /\.(?:css|less|sass|scss|styl|stylus|pcss|postcss)(?:$|\?)/
/** CSS that a module gets as a text is no part of the page. */
const AS_TEXT = /[?&](?:inline|raw|url)\b/
const CSS_MODULE = /\.module\.\w+(?:$|\?)/

const siblingFile = (name: string): string => fileURLToPath(new URL(name, import.meta.url)).replaceAll('\\', '/')
const base64 = (table: Uint8Array): string => Buffer.from(table).toString('base64')
const fileIdOf = (file: string): string => `\0vue-godot-css-table:${file}.js`
const cssFileOf = (id: string): string | undefined => FILE_ID.exec(id)?.[1]
const isTables = (id: string): boolean => id === APP_ID || FILE_ID.test(id)
/** Stands in the code until all CSS is there. */
const markOf = (id: string): string => `__VUE_GODOT_CSS_${createHash('sha256').update(id).digest('hex').slice(0, 16)}__`

export function vueGodotCss(): Plugin[] {
  /** The CSS of each module, as a browser would get it. */
  const texts = new Map<string, string>()
  /** During development: the CSS in the code that Vite has of each table module. */
  const compiled = new Map<string, string>()
  /** What the terminal has shown already. */
  const warned = new Set<string>()
  let isDevelopment = false

  /** `order` has the ids of all modules in the order in which they run, which is also the order of their CSS. */
  const cssFor = (id: string, order: Iterable<string>): string => {
    const file = cssFileOf(id)
    const ids = file === undefined ? [...order].filter((module) => !AS_TEXT.test(module)) : [`${file}?inline`]
    return ids.map((module) => texts.get(module)).filter((text) => text !== undefined).join('\n')
  }
  const compile = (css: string, warn: (message: string) => void): string => {
    const { table, warnings } = compileCss(css)
    // Tailwind alone has twenty selectors for parts of other browsers. A list says it in one line, and once.
    const news = warnings.map(({ kind, message }) => `${kind} ${message}`).filter((text) => !warned.has(text))
    for (const text of news) warned.add(text)
    if (news.length > 0) warn(`The CSS engine leaves out: ${news.join(', ')}`)
    return base64(table)
  }

  const first: Plugin = {
    name: 'vue-godot-css:names',
    // Before Vite takes `page.css?table` for a CSS file.
    enforce: 'pre',
    configResolved({ command }) {
      isDevelopment = command === 'serve'
    },
    async resolveId(source, importer) {
      if (source === APP_STYLES) return APP_ID
      if (source === USER_AGENT_ID) return source
      if (!TABLE_QUERY.test(source)) return null
      const file = await this.resolve(source.replace(TABLE_QUERY, ''), importer, { skipSelf: true })
      return file && fileIdOf(file.id)
    },
    load(id) {
      if (id === USER_AGENT_ID) {
        const { table } = compileCss(readFileSync(new URL('../src/ua.css', import.meta.url), 'utf8'))
        return `export default ${JSON.stringify(base64(table))}`
      }
      if (!isTables(id)) return null
      const file = cssFileOf(id)
      const name = JSON.stringify(id)
      const head = [file === undefined ? '' : `import ${JSON.stringify(`${file}?inline`)}`, `import userAgent from ${JSON.stringify(USER_AGENT_ID)}`]
      if (!isDevelopment) {
        return [
          ...head,
          `import { loadTables } from ${JSON.stringify(siblingFile('tables.js'))}`,
          `export default (host) => loadTables(host, { userAgent, author: "${markOf(id)}" })`,
        ].join('\n')
      }
      if (!compiled.has(id)) compiled.set(id, '')
      return [
        ...head,
        `import { loadSheet, setSheet } from ${JSON.stringify(siblingFile('dev-tables.js'))}`,
        `const isShown = setSheet(${name}, { userAgent, author: "${compile(compiled.get(id)!, (message) => this.warn(message))}" })`,
        `export default (host) => loadSheet(${name}, host)`,
        'if (import.meta.hot) {',
        '  import.meta.hot.accept()',
        "  if (!isShown) import.meta.hot.send('vue-godot:reopen', 'new styles on an open page need vuegodot_css 0.0.17 or later')",
        '}',
      ].join('\n')
    },
    api: {
      // `vue-godot dev` calls this when it has every module.
      vueGodotDev: {
        crawled(order: readonly string[]): string[] {
          const known = new Set(order)
          return [...compiled].flatMap(([id, before]) => {
            const css = cssFor(id, order)
            if (css === before || !known.has(id)) return []
            compiled.set(id, css)
            return [id]
          })
        },
      },
    },
  }

  const collect: Plugin = {
    name: 'vue-godot-css',
    // Without `enforce` it runs after the plugin of Vite that makes CSS of Sass and puts imports together, and before the one that takes the CSS away.
    // Vue adds the attributes of scoped styles between the two, in the place that the config gives it.
    configResolved({ plugins }) {
      const names = plugins.map(({ name }) => name)
      if (names.lastIndexOf('vite:vue') > names.indexOf(collect.name)) {
        throw new Error('vueGodotCss() has to come after vue() in the plugins of the Vite config. Before it, <style scoped> would count for the whole page.')
      }
    },
    transform(code, id) {
      if (CSS_FILE.test(id) && !/[?&](?:raw|url)\b/.test(id)) texts.set(id, code)
    },
    generateBundle: {
      order: 'post',
      handler(_options, bundle) {
        let order: string[] | undefined
        for (const chunk of Object.values(bundle)) {
          if (chunk.type !== 'chunk') continue
          for (const id of Object.keys(chunk.modules).filter(isTables)) {
            order ??= runOrder([...this.getModuleIds()].filter((module) => this.getModuleInfo(module)?.isEntry), (module) => this.getModuleInfo(module))
            chunk.code = chunk.code.replaceAll(markOf(id), compile(cssFor(id, order), (message) => this.warn(message)))
          }
        }
      },
    },
  }

  const last: Plugin = {
    name: 'vue-godot-css:styles',
    enforce: 'post',
    transform(_code, id) {
      // The table has this CSS. So a change of it is no change of this module.
      if (!isDevelopment || !texts.has(id) || AS_TEXT.test(id) || CSS_MODULE.test(id)) return null
      return { code: 'export default ""\nif (import.meta.hot) import.meta.hot.accept()', map: null }
    },
  }

  return [first, collect, last]
}

interface ModuleLinks {
  isIncluded: boolean | null
  importedIds: readonly string[]
  dynamicallyImportedIds: readonly string[]
}

/** The ids of the modules in the bundle in the order in which they run. Those of a dynamic import come last. */
function runOrder(entries: readonly string[], linksOf: (id: string) => ModuleLinks | null): string[] {
  const order: string[] = []
  const seen = new Set<string>()
  const later = [...entries]
  const visit = (id: string): void => {
    if (seen.has(id)) return
    seen.add(id)
    const links = linksOf(id)
    if (!links) return
    links.importedIds.forEach(visit)
    later.push(...links.dynamicallyImportedIds)
    if (links.isIncluded !== false) order.push(id)
  }
  for (let id = later.shift(); id !== undefined; id = later.shift()) visit(id)
  return order
}
