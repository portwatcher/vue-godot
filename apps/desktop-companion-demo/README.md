# desktop-companion-demo

Reference app and test bed of [`@vue-godot/desktop`](../../packages/desktop/README.md):
a desktop companion with a normal window and a transparent, always-on-top
window that holds an animated 3D character. It has no service code and makes
no network request (the sign-in test redirects to itself).

## What it shows

| Feature | Where |
| --- | --- |
| Main window with the desktop API (`<DesktopWindow main>`) | `vue/src/App.vue` |
| Transparent, borderless, on-top companion window, sized in points, remembered | `vue/src/App.vue` |
| Click passthrough: skeleton or world-bounds outline + `v-hit-area` Controls | `vue/src/App.vue`, `vue/src/character.ts` |
| Drag on the character, click toggles a speech bubble | `vue/src/App.vue` |
| Text field that takes the keyboard on demand (IME) and gives the focus back | `vue/src/App.vue` (`focus="on-demand"`) |
| Tray menu with reversible system changes and Quit | `vue/src/App.vue` |
| Browser sign-in against a local redirect, app back to the front | `vue/src/store.ts` |
| Keychain round trip, microphone permission, launch at login, hotkey `Ctrl+Option+P` | `vue/src/store.ts` |
| Frame cap 30 fps, 2 fps and no rendering while hidden, App Nap opt-out | `vue/src/App.vue` (`createPowerPolicy`) |
| Automation for the smoke and the proof (`--smoke`, `--status`, `--commands`, `--bench`) | `vue/src/automation.ts` |

The demo starts as an accessory app (`vue_godot_desktop/macos/activation_policy="accessory"`,
`LSUIElement` in the export preset, `launch_in_background=true`): no Dock icon, no focus
taken at launch, and the companion appears over full-screen apps. The tray's
"Hide Dock icon" switch turns the Dock icon on and off at run time.

Quit from the tray undoes what the demo changed: hotkeys are unregistered, the
Keychain test item (`org.vuegodot.desktop-companion-demo.test`) is removed, and
launch at login is turned off if the demo turned it on.

## Commands

```bash
npm run build:native --workspace=packages/desktop          # the vuegodot_desktop add-on (macOS)
npm run build --workspace=desktop-companion-demo           # Vue bundle → dist/app.js
npm run prepare:addons --workspace=desktop-companion-demo  # godot-js-runtime + add-on into addons/
npm run smoke --workspace=desktop-companion-demo           # headless Godot smoke
npm run proof:macos --workspace=desktop-companion-demo     # real windows on macOS (moves the mouse)
npm run export:macos --workspace=desktop-companion-demo    # exported, arm64, ad-hoc signed app
```

The proof (`scripts/proof/harness.swift`) presses the hotkey as a keyboard
does: Control and Option go down on their own, then P, then they go up again.
It records `hotkey.modifiers_released`, and it releases any modifier it holds
before it stops. A held Control would turn the proof's later clicks into
right clicks.

`prepare:addons` takes godot-js-runtime from the in-tree build when it has a
macOS framework, else from the verified release ZIP in
`.cache/godot-js-runtime-release/godot-4.8/`
(`gh release download godot-js-runtime-v0.1.0-godot-4.8 -p 'godot-js-runtime-v0.1.0.zip' -p SHA256SUMS`;
the version is `RUNTIME_RELEASE` in `scripts/prepare-addons.mjs`;
`--runtime-zip <zip>` takes another one). godot-js-runtime 0.1.0 or newer
exports the add-on's singleton from `godot`. It also removes an
`addons/godotjs` left from the runtime's earlier name.
Godot comes from `npm run setup:godot -- --version 4.8-stable` (after
`node scripts/resolve-latest-godot-stable.mjs --write-catalogs` while 4.8 is
not in the checked-in catalog) or `GODOT_BIN`.
