# screen-3d-demo

A room with two [screens in the 3D world](../../docs/screen-3d.md). Both have a button, a
text field, a list and a select, and both show and change the same guest book and lamp.

| Screen | Made of | Code |
| --- | --- | --- |
| Terminal on the desk | Vue components as Godot nodes: `<Screen3D>` of `@vue-godot/html` | [`Terminal.vue`](vue/src/Terminal.vue) |
| Curved television on the wall | A web page with HTML and CSS: `PageScreen3D` of `@vue-godot/dom` | [`Television.vue`](vue/src/page/Television.vue), [`television.ts`](vue/src/page/television.ts) |

## Play

| Input | Effect |
| --- | --- |
| Mouse on a screen | Click, scroll, drag, type, open the lists |
| Escape, or a click next to a screen | The game gets the keys back |
| W A S D | Walk, while no screen has the keys |
| Right button on a wall | Look around |
| F | First person: the mouse is captured, and the middle of the view points |

## Commands

```bash
npm run build:native --workspace=packages/css         # the add-on for the television
npm run prepare:addons --workspace=screen-3d-demo     # godot-js-runtime and that add-on into addons/
npm run gen:types --workspace=screen-3d-demo
npm run build --workspace=screen-3d-demo
npm run smoke --workspace=screen-3d-demo              # both screens with real input events, no window
npm run bench --workspace=screen-3d-demo              # the time of a frame with 0, 1, 4 and 9 screens
```

`GODOT_JS_RUNTIME_ADDON` and `CSS_ADDON` name the `addons/godot_js_runtime` and
`addons/vuegodot_css` of a release, instead of builds in this repository. Without the add-on of
`@vue-godot/css` the television stays empty, and the rest works. Godot comes from `GODOT_BIN`.

`npm run smoke -- --draw mobile` draws with a renderer of Godot, and `PICTURES=<directory>` keeps
what the camera saw. No window opens on a Mac.

## How the build has both

Templates of Godot nodes and of web pages compile in different ways, so
[`vite.config.ts`](vue/vite.config.ts) has the Vue plugin twice: files in a `page` folder are web
pages. Here `vue` is the whole package and not only its core, because a web page needs the DOM part.
[`platform.ts`](vue/src/platform.ts) comes first: Vue reads `document` once, when it is loaded.
`vueGodotCss()` compiles the CSS of the page, and the script has the tables and the font inside. So an export needs no more files.
