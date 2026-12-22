import { commonJsBundleFormat } from '@vue-godot/runtime-tscn/bundle-format'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'

const root = fileURLToPath(new URL('.', import.meta.url))

export default defineConfig({
  root,
  plugins: [commonJsBundleFormat()],
  define: {
    'process.env': {},
    'process.env.NODE_ENV': JSON.stringify('production'),
    __VUE_OPTIONS_API__: 'true',
    __VUE_PROD_DEVTOOLS__: 'false',
    __VUE_PROD_HYDRATION_MISMATCH_DETAILS__: 'false',
  },
  resolve: { alias: { vue: '@vue/runtime-core' } },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    lib: { entry: 'src/main.ts', formats: ['cjs'], fileName: () => 'app.js' },
    rollupOptions: { external: ['godot'], output: { exports: 'named' } },
    target: 'es2020',
    minify: false,
  },
})
