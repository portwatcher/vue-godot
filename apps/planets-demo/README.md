# planets-demo

The app in the picture at the top of the [root README](../../README.md): one Vue component as a
native app on Windows, macOS, Android and iOS.

| What                       | Where                                                                                          |
| -------------------------- | ---------------------------------------------------------------------------------------------- |
| The interface              | [`App.vue`](vue/src/App.vue): `<Div>`, `<Span>`, `<Pressable>` and `<Input>` of `@vue-godot/html` |
| One or two columns         | [`app.css`](vue/src/app.css), with a media query                                               |
| The space for the camera   | [`useSafeArea.ts`](vue/src/useSafeArea.ts), with `@vue-godot/device`                             |
| The planets                | [`PlanetCircle.vue`](vue/src/PlanetCircle.vue): Godot 3D nodes in a Vue template, two shaders  |
| The size of a unit         | [`main.ts`](vue/src/main.ts): as large on a phone as in a window                               |
| The parts of the slider    | [`theme.ts`](vue/src/theme.ts): a Godot theme                                                  |

There is no code for a single system, except the line that reads the density of the screen on Android.

## Commands

```bash
npm run build --workspace=planets-demo
npm run dev --workspace=planets-demo
```

Extract the [godot-js-runtime release](https://github.com/portwatcher/vue-godot/releases) into this
folder, open `project.godot` in Godot 4.8 or newer and press F5. `npm run smoke:godot` in the root
folder runs the tour below without a window and checks what it leaves.

## The picture in the root README

[`tour.ts`](vue/src/tour.ts) uses the app as a hand would, with real input events at the same seconds
on every system. `scripts/record.mjs` exports the app, runs it on one system and saves each picture
that the app draws there. `scripts/compose.mjs` puts the four recordings into one GIF. The title bars
are a photograph of the real windows, and the bodies of the two phones are drawn.

1. The workflow `README Demo` records Windows, macOS and Android. Get its pictures:

   ```bash
   for system in windows macos android; do
     gh run download <run> --name frames-$system --dir apps/planets-demo/build/frames/$system
   done
   ```

2. Record iOS on a Mac, in a started simulator, with a
   [template for an arm64 simulator](../../docs/platforms/ios.md#an-arm64-simulator):

   ```bash
   IOS_SIMULATOR=<id> IOS_TEMPLATE=<ios.zip> node apps/planets-demo/scripts/record.mjs ios
   ```

3. Make the GIF. It needs ffmpeg and Chrome:

   ```bash
   CHROME_BIN=<chrome> node apps/planets-demo/scripts/compose.mjs
   ```

The font is [Inter](https://rsms.me/inter/), under the [SIL Open Font License](fonts/LICENSE).
