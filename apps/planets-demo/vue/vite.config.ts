import vue from '@vitejs/plugin-vue'
import { vueGodotHtmlCss } from '@vue-godot/html/vite'
import { commonJsBundleFormat } from '@vue-godot/runtime-tscn/bundle-format'
import { defineConfig } from 'vite'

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

export default defineConfig({
  plugins: [
    // godot-js-runtime reads app.js as CommonJS only behind its format banner
    commonJsBundleFormat(),
    vueGodotHtmlCss(),
    vue({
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
  resolve: {
    alias: { vue: '@vue/runtime-core' },
  },
  build: {
    lib: {
      entry: 'vue/src/main.ts',
      formats: ['cjs'],
      fileName: () => 'app.js',
    },
    rollupOptions: {
      external: ['godot', 'godot-js'],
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
