// Three small apps for the hot update, one for each way to write a user interface. Their packages are those of this
// repository. `files` gives the sources for a state of the app, so a test changes the state and saves what is different.
import fs from 'node:fs'
import path from 'node:path'
import {
  copyTemplateDir,
  generateHtmlViteConfig,
  getTemplatesDir,
} from '../../packages/cli/dist/integrate.js'
import { installBuiltRuntime, repoRoot } from '../smoke-utils.mjs'
import { addProbe } from './hot-update-app.mjs'

/** A timer that nobody ends. It has to stop with the code that started it. */
const TICKS = "setInterval(() => Engine.set_meta('ticks', Number(Engine.get_meta('ticks', 0)) + 1), 50)"

export const START = {
  title: 'one',
  /** Code in the `setup` of the root component and of the counter. */
  appCode: '',
  counterCode: '',
  /** Code of the root script: when it loads, and in `_ready`. */
  mainCode: '',
  readyCode: '',
  padding: 10,
  /** A broken template. */
  isBroken: false,
}

const closing = (isBroken) => (isBroken ? '</templat>' : '</template>')

const PLAIN_LOOK = `
  look() {
    return ''
  }`

/** The margin of the card, which is what \`padding\` becomes. */
const HTML_LOOK = `
  look() {
    const margin = (node: Node): number => {
      if (node.is_class('MarginContainer')) return (node as MarginContainer).get_theme_constant('margin_left')
      for (let i = 0; i < node.get_child_count(); i++) {
        const found = margin(node.get_child(i)!)
        if (found >= 0) return found
      }
      return -1
    }
    return String(margin(this))
  }`

const mainScript = ({ imports, setup, look, state }) => `import { createApp } from '@vue-godot/runtime-tscn'
import { Engine, MarginContainer, Node, VBoxContainer } from 'godot'
import App from './App.vue'
${imports}
${state.mainCode}

export default class Root extends VBoxContainer {
  private app: ReturnType<typeof createApp> | null = null

  _ready() {
    ${state.readyCode}
    const app = createApp(App)
    ${setup}
    app.mount(this)
    this.app = app
  }

  _exit_tree() {
    this.app?.unmount()
    this.app = null
  }
${look}
}
`

const counterSetup = (state) => `
<script setup lang="ts">
import { ref } from 'vue'

const count = ref(0)
${state.counterCode}
</script>
`

const router = `// First: the router looks for \`window\` and \`document\` as soon as this file runs
import './platform'
import { createRouter, createWebHistory } from 'vue-router'
import Counter from './Counter.vue'

export const router = createRouter({
  history: createWebHistory('/'),
  routes: [
    { path: '/', component: Counter, props: { label: 'child' } },
    { path: '/more', component: Counter, props: { label: 'more' } },
  ],
})
`

const nodes = {
  viteConfig: () => fs.readFileSync(path.join(getTemplatesDir(), 'vue/vite.config.ts'), 'utf-8'),
  hasStyles: false,
  hasRouter: false,
  files: (state) => ({
    'main.ts': mainScript({ imports: '', setup: '', look: PLAIN_LOOK, state }),
    'App.vue': `<template>
  <Label :text="'title ${state.title}'"></Label>
  <Button :text="'app ' + count" @pressed="count++"></Button>
  <counter label="child"></counter>
${closing(state.isBroken)}

<script setup lang="ts">
import { ref } from 'vue'
import Counter from './Counter.vue'

const count = ref(0)
${state.appCode}
</script>
`,
    'Counter.vue': `<script setup lang="ts">
import { ref } from 'vue'

defineProps<{ label: string }>()
const count = ref(0)
${state.counterCode}
</script>

<template>
  <Button :text="label + ' ' + count" @pressed="count++"></Button>
</template>
`,
  }),
}

const html = {
  viteConfig: generateHtmlViteConfig,
  hasStyles: true,
  hasRouter: true,
  files: (state) => ({
    'main.ts': mainScript({
      imports: `import { htmlPlugin } from '@vue-godot/html'\nimport { router } from './router'\nimport './app.css'\n${TICKS}`,
      setup: 'app.use(htmlPlugin)\n    app.use(router)\n    void router.push(router.options.history.location)',
      look: HTML_LOOK,
      state,
    }),
    'platform.ts': "import '@vue-godot/browser/register'\n",
    'router.ts': router,
    'app.css': `.card { padding: ${state.padding}px; }\n`,
    'App.vue': `<template>
  <Div class="card">
    <Span>title ${state.title}</Span>
    <Button @click="count++">app {{ count }}</Button>
    <Button @click="$router.push('/more')">open more</Button>
    <router-view></router-view>
  </Div>
${closing(state.isBroken)}

<script setup lang="ts">
import { ref } from 'vue'

const count = ref(0)
${state.appCode}
</script>
`,
    'Counter.vue': `<template>
  <Button @click="count++">{{ label }} {{ count }}</Button>
</template>
${counterSetup(state).replace("const count", 'defineProps<{ label: string }>()\nconst count')}`,
  }),
}

const web = {
  viteConfig: () => `import tailwindcss from '@tailwindcss/vite'
import vue from '@vitejs/plugin-vue'
import { vueGodotCss } from '@vue-godot/css/vite'
import { commonJsBundleFormat } from '@vue-godot/runtime-tscn/bundle-format'
import { defineConfig } from 'vite'

export default defineConfig(({ mode }) => ({
  plugins: [commonJsBundleFormat(), tailwindcss(), vueGodotCss(), vue()],
  define: {
    'process.env': {},
    'process.env.NODE_ENV': JSON.stringify(mode),
  },
  build: {
    lib: { entry: 'vue/src/main.ts', formats: ['cjs'], fileName: () => 'app.js' },
    rollupOptions: {
      external: ['godot'],
      output: { chunkFileNames: 'chunks/[name].js', exports: 'named' },
    },
    target: 'es2020',
    minify: false,
  },
}))
`,
  hasStyles: true,
  hasRouter: true,
  files: (state) => ({
    'main.ts': `import { document } from './platform'
import { SurfaceHost } from '@vue-godot/css/host'
import { createApp, type App as VueApp } from 'vue'
import { Control, Engine } from 'godot'
import loadStyles from 'virtual:vue-godot-css'
import loadSheet from './sheet.css?table'
import App from './App.vue'
import { router } from './router'
import './app.css'
${TICKS}
${state.mainCode}

const environment = { width: 800, height: 600, pixelRatio: 1, dark: false, reducedMotion: true, hover: true, safeArea: [0, 0, 0, 0] as [number, number, number, number] }

export default class Root extends Control {
  private app: VueApp | null = null
  private host: SurfaceHost | null = null

  _ready() {
    ${state.readyCode}
    const host = new SurfaceHost()
    this.host = host
    this.add_child(host.control)
    loadStyles(host)
    loadSheet(host)
    const app = createApp(App)
    app.use(router)
    app.mount(document.body)
    this.app = app
    document.attach(host, environment)
  }

  _exit_tree() {
    this.app?.unmount()
    this.app = null
    document.detach()
    this.host?.dispose()
    this.host = null
  }

  press(text: string) {
    const button = [...document.querySelectorAll('button')].find((entry) => entry.textContent === text) as HTMLButtonElement | undefined
    button?.click()
    return button !== undefined
  }

  /** From the CSS of the component, from a class of Tailwind and from a CSS file of its own. */
  look() {
    const style = getComputedStyle(document.querySelector('.card')!)
    return [style.paddingLeft, style.marginLeft, style.rowGap].map((size) => parseFloat(size)).join(' ')
  }
}
`,
    'platform.ts': `import '@vue-godot/browser/register'
import { installDom } from '@vue-godot/dom'

export const document = installDom()
`,
    'router.ts': router,
    // This project is in a folder that Git ignores, so Tailwind has to hear where the sources are.
    'app.css': '@import "tailwindcss" source("./");\n',
    'sheet.css': `.card { row-gap: ${state.padding}px; }\n`,
    'App.vue': `<template>
  <div class="card flex flex-col ml-[${state.padding}px]">
    <p>title ${state.title}</p>
    <button @click="count++">app {{ count }}</button>
    <button @click="$router.push('/more')">open more</button>
    <router-view></router-view>
  </div>
${closing(state.isBroken)}

<script setup lang="ts">
import { ref } from 'vue'

const count = ref(0)
${state.appCode}
</script>

<style scoped>
.card {
  padding: ${state.padding}px;
}
</style>
`,
    'Counter.vue': `<template>
  <button @click="count++">{{ label }} {{ count }}</button>
</template>
${counterSetup(state).replace("const count", 'defineProps<{ label: string }>()\nconst count')}`,
  }),
}

export const ROUTES = { nodes, html, web }

/** Writes the files that differ from those on the disk. */
export function saveApp(route, directory, state) {
  for (const [name, text] of Object.entries(ROUTES[route].files(state))) {
    const file = path.join(directory, 'vue/src', name)
    if (!fs.existsSync(file) || fs.readFileSync(file, 'utf-8') !== text) fs.writeFileSync(file, text)
  }
}

/** A Godot project below the repository, so that it finds the packages of the repository. */
export function createApp(route, directory) {
  fs.rmSync(directory, { recursive: true, force: true })
  fs.mkdirSync(path.join(directory, 'vue/src'), { recursive: true })
  copyTemplateDir(path.join(getTemplatesDir(), 'godot'), directory, { '{{PROJECT_NAME}}': `hot-update-${route}` }, directory)
  fs.writeFileSync(path.join(directory, 'package.json'), JSON.stringify({ name: `hot-update-${route}`, private: true, type: 'commonjs' }))
  fs.writeFileSync(path.join(directory, 'vue/vite.config.ts'), ROUTES[route].viteConfig())
  installBuiltRuntime(directory)
  if (route === 'web') {
    const scene = path.join(directory, 'app.tscn')
    fs.writeFileSync(scene, fs.readFileSync(scene, 'utf-8').replace('type="VBoxContainer"', 'type="Control"'))
    const addon = process.env.CSS_ADDON ?? path.join(repoRoot, 'packages/css/addon/vuegodot_css')
    fs.cpSync(addon, path.join(directory, 'addons/vuegodot_css'), { recursive: true })
  }
  // The editor would write the list of the add-ons at its first start.
  const addons = fs.readdirSync(path.join(directory, 'addons'))
  fs.mkdirSync(path.join(directory, '.godot'), { recursive: true })
  fs.writeFileSync(path.join(directory, '.godot/extension_list.cfg'), addons.map((name) => `res://addons/${name}/${name}.gdextension\n`).join(''))
  addProbe(directory)
  saveApp(route, directory, START)
}
