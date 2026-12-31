# @vue-godot/updater

Update an installed app without a new APK. The app downloads a signed pack with the scripts and
assets of the new version, restarts, and runs it. When the new version does not start, the next
start uses the last good one.

A pack replaces what Godot loads from `res://`: scripts, bytecode, scenes, pictures. It cannot
replace native code, so a release with another native part still needs a full app.

How to set up an app and a release job is in [In-app updates](../../docs/in-app-updates.md).

## Installation

```sh
npm install @vue-godot/updater
```

Copy `node_modules/@vue-godot/updater/addon/vuegodot_updater` to `addons/` of the project, and
make its script the **first** autoload in `project.godot`:

```ini
[autoload]

VueGodotUpdater="*res://addons/vuegodot_updater/updater.gd"
```

The add-on is GDScript and has no native library. It mounts the pack before Godot loads the main
scene, so do not load scripts of the app in an autoload before it.

## Quick start

```ts
import { isUpdateError, updater } from '@vue-godot/updater'

// At every start, when the first screen works.
updater.confirm()

// `pack` is { url, manifest, signature } from your server.
if (updater.accepts(pack) === 'ok' && (await askTheUser())) {
  try {
    await updater.download(pack.url, pack, {
      onProgress: (received, total) => (progress.value = received / total),
      signal: controller.signal,
    })
    updater.restart()
  } catch (error) {
    if (isUpdateError(error)) showMessage(error.code)
  }
}
```

## Provided APIs

| Function                                                                 | What it does                                                                                                                                                                                                                  |
| ------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `updater.state()`                                                        | `{ nativeId, builtIn, running, failed, startMs }`. `builtIn` is the installed app, `running` the scripts that run now, each `{ version, name }`. `failed` lists the versions that are refused because they did not start      |
| `updater.accepts({ manifest, signature })`                               | Whether the app can use this pack; see below                                                                                                                                                                                  |
| `updater.download(url, { manifest, signature }, { onProgress, signal })` | Downloads and checks the pack, and sets it as the next version. The running version does not change                                                                                                                           |
| `updater.restart()`                                                      | Ends the app and starts it again                                                                                                                                                                                              |
| `updater.confirm()`                                                      | Says that the running version works. Call it at every start                                                                                                                                                                   |
| `UpdateError`, `isUpdateError(error)`                                    | What `download()` rejects with; `code` is the reason. After an abort it rejects with the reason of the signal, an `AbortError` by default. That one has a numeric `code` as in browsers, so test with `isUpdateError()` first |

| `accepts()`     | Meaning                                                                           |
| --------------- | --------------------------------------------------------------------------------- |
| `ok`            | The pack can be downloaded                                                        |
| `not-newer`     | The running or the installed version is the same or newer                         |
| `other-native`  | The pack needs another native part, or the app has no updater: offer the full app |
| `failed-before` | This version did not start two times                                              |
| `bad-signature` | No public key of the app fits                                                     |
| `bad-manifest`  | A field is missing or wrong, or the pack is for another app                       |

`download()` can also fail with:

| `code`     | Meaning                                                                             |
| ---------- | ----------------------------------------------------------------------------------- |
| `network`  | No connection, an answer other than 200, or no new byte for 30 seconds              |
| `storage`  | No space, or the file cannot be written                                             |
| `bad-file` | The file is not the one that the manifest names                                     |
| `busy`     | Another download runs, or the running version is new and has not called `confirm()` |

A failed or cancelled download leaves nothing behind and can be tried again; it starts from the
beginning. A download goes on only while the app is on the screen.

## Behaviour

- **Every start checks again.** The signature, the app, the native part, the version and the
  SHA-256 of the file. A pack that fails a check is deleted, and the version before it runs.
- **A new version is on trial** until `confirm()`. A start that finds an unconfirmed trial goes
  back to the last good version. An app can also be ended by the user or the system during a
  trial, so after one failure `accepts()` still says `ok` and `download()` uses the file that is
  there; after two the version is refused.
- **A main scene that does not load** ends the trial at once. The first start of a new version loads
  the main scene before Godot does. When a script of the scene is broken, the app starts again by
  itself with the last good version; Godot alone would show "Unable to start engine!" and wait. There
  is one such restart, and none when the failure cannot be saved. An error after the scene has loaded
  is for the app to show.
- **A newer app wins.** After the installation of an app with the same or a higher version, its
  older packs are deleted.
- **User data is not touched.** The add-on writes only to `user://vue_godot_updater`.
- `restart()` uses `OS.set_restart_on_exit()`. In a project that the Godot editor started, or with
  arguments like `--path` or `--main-pack`, the new process does not get them; use an exported app.

## Making a pack

```sh
npx vue-godot-update pack app.apk --out release --exclude '*.dat'
openssl dgst -sha256 -sign private.pem -out release/manifest.sig release/manifest.signed
npx vue-godot-update verify release --key public.pem
```

For an iOS app give it the project as a ZIP, from the same project and preset as the app:
`godot --headless --export-pack iOS project.zip`.

`pack` takes the files out of the export, so the pack has the same bytes. It writes
`pack.zip`, `manifest.json` and `manifest.signed`, the exact bytes to sign. In a pattern `*` stays
in one folder and `**` does not. It leaves out what Godot reads before the mount: `project.godot`,
`.gdextension` files, this add-on and `vue_godot_update.json`.

It needs Node.js 20.15 or newer.

## Tests

`npm test` needs only Node.js. `GODOT_BIN=<Godot> npm run smoke` runs the add-on in Godot: every
refusal, a broken connection, a killed app, damaged files, a broken main scene, and the way back.

## Requirements

Godot 4.8. Tested on Android; the add-on uses no Android API. iOS does not allow an app to start
itself again: do not call `restart()` there. The new version runs when the user starts the app the
next time. When the main scene of a new version does not load, iOS shows an empty page
until the user closes the app; the next start runs the last good version.

## License

MIT
