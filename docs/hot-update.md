# Hot update during development

`npm run dev` runs `vue-godot dev`. Save a `.vue` file and the running app shows the new UI. State such as a `ref` stays when
Vue can keep it. When it cannot, the page opens again without a restart of the app.

This page starts with the design. The parts for users follow it.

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

- A build has none of this: the plugin exists only inside `vue-godot dev`, and `vite build` does not load it. A test checks the bundle.
- The JavaScript runtime stays as it is.
- The CSS engine gets one method, `clear_tables()`. Until now it could only add rules. Without it a removed rule would stay, and each save
  would make the table longer. From JavaScript the only way around is a new surface, which loses focus, scroll positions and typed text.
- In the editor the client only loads the modules. The reload of the editor works as before, with its own copy of the scripts.
