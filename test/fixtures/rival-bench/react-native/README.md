# The list of the race in React Native

`scripts/bench-webview-android.mjs` measures the page `packages/dom/bench/page.vue`, 143 rows of 7 elements, also as an app of
[React Native](https://reactnative.dev) 0.89.1 on Android: the template of a new project, with its New Architecture and Hermes, as a
release build for arm64.

```bash
RACE_NDK=<NDK 28.2.13676358> node scripts/bench-react-native-build.mjs
node scripts/bench-webview-android.mjs --serial <id> --engines godot,react-native --pages list --phases steps,cost,idle
```

The first command downloads React Native from npm, and Gradle and its libraries from their usual places, into `RIVALS_HOME`
(`~/.cache/rival-bench` without it). It needs `uvx`, which makes the two fonts. `RACE_NDK` is only for an SDK without this NDK: with
an older one the app is built, but does not start.

| engine                   | what it is                                                                                       |
| ------------------------ | ------------------------------------------------------------------------------------------------ |
| `react-native`           | the app as the installer leaves it                                                               |
| `react-native-compiled`  | the same after `cmd package compile -m speed`, so all of its Java and Kotlin is machine code     |
| `react-native-pressable` | the same as the second, and `Open` is a `Pressable` with a text in it, not a text with `onPress` |

## What starts and what ends each number

React Native does the script and the layout on one thread and the views and their drawing on another one, the main thread. The module
in `android/Race.kt` writes down the start and the end of every message that these two threads handle.

- **A step** goes from the change of the state to the second frame of the display after it. Its time is the time in which at least
  one of the two threads worked. Where both worked at once it counts once, and waiting for the display does not count.
- The time of the step `nothing` is what the measuring itself costs, 0.7 ms. It is not taken away.
- The threads that give the picture to the GPU are not in it, as in a browser. For vue-godot they are, because Godot does that on
  its main thread. The processor time of the whole process has everything on both sides.
- **The start** goes from the start of the process to the second frame after the first list.

## What is not the same

- **All 143 rows exist**, as in the other engines: `views` in the answers is 1,010 with the list and 9 without it. React Native recommends
  `FlatList` for long lists, which has only the rows near the screen. It answers another question.
- **A row is a component with `memo`**, so a change of one row renders one row. Vue compares the whole list.
- **The colors are in a context**, because React Native has no variables for colors: with another theme each row renders again.
- `Scroll.tsx` has the lists of `packages/dom/bench/scroll.vue`. There `cells` and `rows` are a `FlatList`.
