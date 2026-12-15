import vue from '@vitejs/plugin-vue'
import { DESKTOP_COMPONENT_TAGS } from '@vue-godot/desktop/tags'
import { commonJsBundleFormat } from '@vue-godot/runtime-tscn/bundle-format'
import { defineConfig } from 'vite'

const desktopTags: readonly string[] = DESKTOP_COMPONENT_TAGS

export default defineConfig({
  plugins: [
    // godot-js-runtime reads app.js as CommonJS only behind its format banner.
    commonJsBundleFormat(),
    vue({
      template: {
        compilerOptions: {
          // Nothing is a native platform element in Godot.
          isNativeTag: () => false,
          // Uppercase tags are Godot nodes, except the @vue-godot/desktop components.
          isCustomElement: (tag) => tag[0] === tag[0].toUpperCase() && !desktopTags.includes(tag.toLowerCase()),
        },
      },
    }),
  ],
  define: {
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
      external: ['godot'],
      output: {
        chunkFileNames: 'chunks/[name].js',
        exports: 'named',
      },
    },
    target: 'es2020',
    minify: false,
  },
})
