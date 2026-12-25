// Compiles pages with the Vue package and in the mode that a caller wants. `bundle` of `lib.mjs` has Vue 3.5 only.
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { vaporCompiler } from '../dist/vapor.js'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

/** Vue 3.5, and the release candidate of 3.6 that has Vapor. Both are development dependencies. */
export const VUE = 'vue'
export const VUE_VAPOR = 'vue-vapor'

/** Compiles `.vue` files with the compiler of the Vue package `vue`. `vapor` has the options of `vaporCompiler`. */
const vueFiles = (vue, vapor) => ({
  name: 'vue',
  setup(builder) {
    const stock = createRequire(import.meta.url)(`${vue}/compiler-sfc`)
    const { compileScript, parse } = vapor ? vaporCompiler(stock, vapor) : stock
    builder.onLoad({ filter: /\.vue$/ }, (args) => {
      const { descriptor } = parse(fs.readFileSync(args.path, 'utf8'), { filename: args.path })
      const id = path.basename(args.path, '.vue').toLowerCase()
      const { content } = compileScript(descriptor, {
        id, isProd: true, inlineTemplate: true, genDefaultAs: 'component', templateOptions: { compilerOptions: { mode: 'module', expressionPlugins: ['typescript'] } },
      })
      const scope = descriptor.styles.some(({ scoped }) => scoped) ? `component.__scopeId = 'data-v-${id}'\n` : ''
      return { contents: `${content}\n${scope}export default component`, loader: 'ts' }
    })
  },
})

/** The alias for `app`, the file in `bench/apps` that starts the pages: they import `createPage` from `bench-app`. */
export const appAlias = (app = 'vdom') => ({ 'bench-app': path.join(root, `bench/apps/${app}.ts`) })

export function bundle(entry, outfile, { format = 'cjs', alias = {}, app, vue = VUE, vapor, minify = false } = {}) {
  return build({
    entryPoints: [path.join(root, entry)],
    outfile,
    bundle: true,
    format,
    minify,
    metafile: true,
    target: 'es2022',
    external: ['godot'],
    alias: { vue: `${vue}/dist/vue.runtime.esm-bundler.js`, ...appAlias(app), ...alias },
    define: {
      // Vite resolves the addresses of its chunks against this. A CommonJS file has none.
      'import.meta.url': '"http://localhost/_nuxt/main.js"',
      'import.meta.resolve': 'undefined',
      'process.env.NODE_ENV': '"production"',
      __VUE_OPTIONS_API__: 'true',
      __VUE_PROD_DEVTOOLS__: 'false',
      __VUE_PROD_HYDRATION_MISMATCH_DETAILS__: 'false',
    },
    banner: { js: format === 'cjs' ? '/*! godot-js-runtime:format=commonjs */' : '' },
    plugins: [vueFiles(vue, vapor)],
    logLevel: 'warning',
  })
}
