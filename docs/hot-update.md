# Hot update during development

`npm run dev` runs `vue-godot dev`. Save a `.vue` file and the running app shows the new UI, usually within a tenth of a second. State
such as a `ref` stays when Vue can keep it. When it cannot, the page opens again without a restart of the app.

## Use it

1. `npm run dev`, and leave it running.
2. Start the app: **F5** in the Godot editor, or `godot --path .`.
3. Change a file and save.

New projects of `vue-godot create` and `vue-godot integrate` have this. In an older project:

1. `npm install -D @vue-godot/cli@latest`. Vite has to be 6 or later.
2. In `package.json`: `"dev": "vue-godot dev"`. Its `--config` names another Vite config than `vue/vite.config.ts`.
3. The root script has to unmount the app in `_exit_tree()`, as [generated projects do](./performance.md#repeated-mount-and-editor-reload).
4. A `define` of `process.env.NODE_ENV` in the Vite config needs no change: `vue-godot dev` always takes the development code of Vue.

`npm run dev` writes development files into `dist/`. **Run `npm run build` before you export.** An exported app cannot run the development
files. `npm run check:exports` reports an error while they are there, and `vue-godot doctor` a warning.

## What stays after a save

| You change | What happens |
| --- | --- |
| Only the `<template>` of a component | It draws anew. All state stays |
| The `<script>` of a component | This component starts again, with those inside it. All others keep their state |
| `<style>`, a CSS file, a new class of Tailwind | The new look shows. All state stays |
| A module that components import, such as a helper or a store | It runs again, and the components that import it start again |
| The root script (`main.ts`), or a module that only it imports, such as the router | The page opens again |
| The Vite config | The server starts again, and the page opens again |
| Something that does not compile, or throws while it starts | The last version goes on, with the error on top. Repair it and save |

**The page opens again** means: `_exit_tree()` and `_ready()` of the root script run, and all JavaScript of the app starts from the
beginning. The Godot process and its window stay. Every `ref`, timer and connection of the old code is gone. The page of Vue Router stays
with `createWebHistory()` and `createWebHashHistory()`.

A module can say itself how it takes a change: `import.meta.hot` works as in [Vite](https://vite.dev/guide/api-hmr), with `accept`,
`dispose`, `data`, `prune`, `invalidate` and `on`. `import.meta.hot.send('vue-godot:reopen', reason)` opens the page again.

## Routes

### Nodes and `@vue-godot/html`

Nothing to set up. Style sheets that come through `vueGodotHtmlCss()` update too.

### Web pages with `@vue-godot/dom` and `@vue-godot/css`

`vueGodotCss()` compiles the CSS in a build and during development:

```ts
// vite.config.ts
import tailwindcss from '@tailwindcss/vite'
import vue from '@vitejs/plugin-vue'
import { vueGodotCss } from '@vue-godot/css/vite'
import { commonJsBundleFormat } from '@vue-godot/runtime-tscn/bundle-format'

export default defineConfig({
  plugins: [commonJsBundleFormat(), tailwindcss(), vue(), vueGodotCss()],
  // `build` as in every other project
})
```

```ts
// main.ts
import loadStyles from 'virtual:vue-godot-css'
import './app.css'

loadStyles(host) // a `SurfaceHost`
```

The [README of `@vue-godot/css`](../packages/css/README.md#with-vite) has the rest. New styles on an open page need version 0.0.17 or later of the
`vuegodot_css` add-on. With an older one the page opens again.

## With the editor open

The editor and the running app follow the same files. `dist/app.js` stays the same during `npm run dev`, so the editor has no scene to
reload for each save, and `dist/dev/` has a `.gdignore`.

## Not supported yet

- **Phones and exported apps.** The app reads the files of the project folder, so it has to run on the same computer.
- **Routers with `createMemoryHistory()`** begin at their first page when the page opens again.
- **`public/`** of Vite: `npm run dev` does not copy it. Run `npm run build` once after a change there.
- **Nodes that a component made itself** and put outside its own nodes: free them in `onBeforeUnmount`, as for any other unmount.
- **CSS tables that you load with `host.loadTable()`** beside `vueGodotCss()` are gone after the first change of a style.
- **Changes of scenes, resources and GDScript.** Godot has its own ways for them.

## When something does not update

| You see | Reason |
| --- | --- |
| The app does not follow at all | It runs a build. Start it again after `npm run dev` says `ready` |
| The page opens again after each save | Something between the file and `main.ts` accepts no change. A `.vue` file always does |
| On Windows with Tailwind, it opens again for a `.vue` file too | `@vue-godot/cli` is older than 0.0.17. Update it |
| `vue-godot dev needs Vite 6 or later` | Update `vite` and `@vitejs/plugin-vue` |
| `vueGodotCss() has to come after vue()` | Change the order in `plugins`. Otherwise `<style scoped>` would count for the whole page |

## Design

### How the code reaches the app

| Way | For | Against |
| --- | --- | --- |
| **Files in `dist/dev/`** (chosen) | No port and no network, so nothing has to be kept away from other computers or taken out of a build. The app also starts when no server runs. The editor sees the same files | The app looks for changes (about 26 µs for each look, 20 looks each second). Only for an app that reads the project folder: no phones |
| Vite's server with a WebSocket | The protocol of a browser. Would work for phones | A port, an address inside the app, reconnects, permission for the network. The first start needs the server, and a script must be ready synchronously while `fetch` is not |
| `vite build --watch` and a look at `dist/app.js` | Nothing new | Knows no single modules, so no state can stay. Bundles everything for each save |

Vite does the work in both of the first two: it resolves, transforms, watches, and prepares the dependencies. `@vitejs/plugin-vue` adds the
hot update code of Vue, as for a browser. `vue-godot dev` runs the project's own Vite as a library, without a server that listens
(`middlewareMode`, `ws: false`).

### Parts

1. **`vue-godot dev`** (`packages/cli/src/dev/`) asks Vite for every module that the entry reaches and writes each one to its own file. A small
   manifest names the files and the version of each, which is a hash of its text. `dist/app.js` becomes a stub that never changes.
   Vite's watcher tells most saves within milliseconds. It misses some: while it starts, and a second save of the same file within 50 ms, as
   when a formatter runs after the editor. So the command also compares the times of the source files every 200 ms.
2. **The client** (`packages/cli/client/`), copied to `dist/dev/`, loads the modules, gives them `import.meta.hot` with Vite's rules, and
   follows the manifest. A changed module goes up through its importers until one accepts it.
3. **Reopening.** When no module accepts a change, such as one in `main.ts`, the client unmounts the apps, calls `_exit_tree`, restarts the
   JavaScript of the app with `Script.reload()`, and calls `_ready` on the same nodes again. The restart ends every timer and connection of
   the old code. The address of the router goes over.
4. **Errors.** Code that does not compile never reaches the app: the last version goes on, with the error on top. When new code throws, the
   client goes back to the last version that worked. The next save tries again.
5. **CSS of web pages.** `@vue-godot/css/vite` compiles all CSS of a page to one table, in a build and during development. A change replaces
   the table on each living page.

### What it does not touch

- A build has none of this: the plugin exists only inside `vue-godot dev`, and `vite build` does not load it. `npm run smoke:hot-update` and
  `npm run smoke:cli` look for its code in builds, and the first one also checks that the app of a build has no connection.
- The JavaScript runtime stays as it is.
- The CSS engine gets one method, `clear_tables()`. Until now it could only add rules. Without it a removed rule would stay, and each save
  would make the table longer. From JavaScript the only way around is a new surface, which loses focus, scroll positions and typed text.
- In the editor the client only loads the modules. The reload of the editor works as before, with its own copy of the scripts.

### Tests

| Command | What it checks |
| --- | --- |
| `npm test --workspace=packages/cli` | The rules for modules, and the server: which files change, errors, several entries, no port |
| `npm test --workspace=packages/css` | The Vite plugin in a build |
| `npm run smoke:hot-update` | Three apps in Godot without a window: nodes, HTML, web page. State, styles, errors, reopening and the page of the router, then 100 more saves. Nodes, objects, memory and timers must not grow. `GODOT_BIN` and the add-ons are needed |
| `npm run smoke:editor-reload` | The editor beside it |

The server was also tried with Vite 7 and 8.
