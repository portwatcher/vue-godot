# Android Demo

Reference app of [`@vue-godot/android`](../../packages/android/README.md): one screen
for each service. How to build, export and check it is in the
[Android guide](../../docs/platforms/android.md#android-layer).

- `vue/src/sign-in.ts`: a sign-in that also works when Android ends the app while the
  page is open.
- `vgdemo://run/<screen>/<action>` does what a button does, e.g.
  `vgdemo://run/insets/keyboard`.
- `scripts/proof-android.mjs` serves the sign-in page, drives the exported APK and
  prints a table. It uninstalls the demo app at the end.
