import vue from '@vitejs/plugin-vue'
import { commonJsBundleFormat } from '@vue-godot/runtime-tscn/bundle-format'
import { defineConfig } from 'vite'

export default defineConfig(({ mode }) => ({
  plugins: [
    // godot-js-runtime reads app.js as CommonJS only behind its format banner
    commonJsBundleFormat(),
    vue({
      template: {
        compilerOptions: {
          // There are no browser-native HTML elements in Godot
          isNativeTag: () => false,
          // Uppercase tags → Godot nodes via ClassDB (custom elements)
          isCustomElement: (tag) => tag[0] === tag[0].toUpperCase(),
        },
      },
    }),
  ],
  define: {
    'process.env': {},
    // Vue leaves its warnings out of the bundle in production mode.
    'process.env.NODE_ENV': JSON.stringify(mode),
    __VUE_OPTIONS_API__: 'true',
    __VUE_PROD_DEVTOOLS__: 'false',
    __VUE_PROD_HYDRATION_MISMATCH_DETAILS__: 'false',
  },
  resolve: {
    // `vue` → `@vue/runtime-core` so the DOM renderer is tree-shaken
    alias: { vue: '@vue/runtime-core' },
  },
  build: {
    lib: {
      entry: 'vue/src/main.ts',
      formats: ['cjs'],
      fileName: () => 'app.js',
    },
    // everything provided by the engine/runtime stays external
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
}))
