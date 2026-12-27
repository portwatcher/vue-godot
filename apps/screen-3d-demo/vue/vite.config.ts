import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import vue from '@vitejs/plugin-vue'
import { compileCss } from '@vue-godot/css/compiler'
import { commonJsBundleFormat } from '@vue-godot/runtime-tscn/bundle-format'
import { defineConfig, type Plugin } from 'vite'

// Tags provided by @vue-godot/html — kept in sync with htmlTags from the package.
// Listed here to avoid importing at config-load time (Node ESM resolution).
const htmlTags = [
  'a',
  'activityindicator',
  'audio',
  'cameraview',
  'dialog',
  'div',
  'form',
  'img',
  'span',
  'button',
  'input',
  'keyboardavoidingview',
  'label',
  'modal',
  'textarea',
  'select',
  'option',
  'overlay',
  'pressable',
  'progress',
  'safeareaview',
  'screen',
  'screen3d',
  'screenstack',
  'scrollview',
  'switch',
  'canvas',
  'video',
  'svg',
  'virtuallist',
]

/** The components of the web page. All others are Godot nodes. */
const pages = /\/page\/[^/]+\.vue$/

/** Writes what the engine of @vue-godot/css needs: a font, the CSS of the web page and the defaults of HTML, both compiled. */
function pageFiles(): Plugin {
  const font = createRequire(import.meta.url).resolve('@fontsource-variable/inter/files/inter-latin-wght-normal.woff2')
  const tables = {
    'html.vgcss': '../../../packages/css/src/ua.css',
    'page.vgcss': './src/page/page.css',
    'bench.vgcss': './src/bench/page/bench.css',
  }
  return {
    name: 'page-files',
    generateBundle() {
      // Not `.woff2`: Godot would import it as a font of its own.
      this.emitFile({ type: 'asset', fileName: 'inter.bin', source: readFileSync(font) })
      for (const [fileName, source] of Object.entries(tables)) {
        const file = fileURLToPath(new URL(source, import.meta.url))
        this.addWatchFile(file)
        const { table, warnings } = compileCss(readFileSync(file, 'utf8'), { filename: file })
        if (fileName !== 'html.vgcss') for (const { kind, message } of warnings) this.warn(`${kind}: ${message}`)
        this.emitFile({ type: 'asset', fileName, source: table })
      }
    },
  }
}

export default defineConfig({
  plugins: [
    // godot-js-runtime reads app.js as CommonJS only behind its format banner
    commonJsBundleFormat(),
    pageFiles(),
    // A web page compiles as for a browser
    vue({ include: pages }),
    vue({
      include: /\.vue$/,
      exclude: pages,
      template: {
        compilerOptions: {
          // Nothing is a native platform element in Godot
          isNativeTag: () => false,
          // Uppercase tags are Godot nodes (custom elements) UNLESS
          // @vue-godot/html provides a component for them
          isCustomElement: (tag) =>
            tag[0] === tag[0].toUpperCase() &&
            !htmlTags.includes(tag.toLowerCase()),
        },
      },
    }),
  ],
  define: {
    'process.env.NODE_ENV': '"production"',
    'process.env': {},
  },
  // `vue` is not replaced by its core here, as it is in an app without a web page: the page needs
  // the DOM part of it. Both parts of the app share the one core.
  build: {
    lib: {
      entry: 'vue/src/main.ts',
      formats: ['cjs'],
      fileName: () => 'app.js',
    },
    rollupOptions: {
      external: ['godot'],
      output: {
        // Stable chunk paths avoid stale Godot editor resource dependencies
        // when Vite rebuilds while the project is open.
        chunkFileNames: 'chunks/[name].js',
        exports: 'named',
      },
    },
    target: 'es2020',
    minify: false,
  },
})
