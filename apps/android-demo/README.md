# Android Demo

Reference app of [`@vue-godot/android`](../../packages/android/README.md): one screen
for each service. How to build, export and check it is in the
[Android guide](../../docs/platforms/android.md#android-layer).

- `vue/src/sign-in.ts`: a sign-in that also works when Android ends the app while the
  page is open.
- `vgdemo://run/<screen>/<action>` does what a button does, e.g.
  `vgdemo://run/insets/keyboard`.
- `project.godot` turns every service on. `export:android -- plain` builds the same app
  with the services off; the proof compares the permissions of both.
- **Test on a phone** (`vue/src/phone-test`): one APK that checks every service with a
  person. It says what to do, goes on after a restart and keeps the results in the app.
- **Update** shows [`@vue-godot/updater`](../../packages/updater/README.md).
  `export:updates` exports three versions, and `proof:update` updates one into the next on an
  emulator, with a broken version, a broken connection and a full disk.
- `scripts/proof-android.mjs` serves the sign-in page, drives the exported APK on an
  emulator and prints a table; `--serial <id>` chooses the emulator, `--only <text>` and
  `--repeat <n>` choose checks. `--grpc <port>` of an emulator started with
  `-grpc <port>` plays a tone into its microphone. It uninstalls the demo app at the end.
  The camera checks need an emulator with `-camera-back virtualscene` and a front camera.
  `--shots <folder>` keeps pictures of the turned phone: look whether they are upright. The
  scene of `-camera-front emulated` does not follow every turn of the phone; use
  `-camera-front image360:<picture>` there.
