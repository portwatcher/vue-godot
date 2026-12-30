# The list of the race in NSH and PocketJS

`scripts/bench-rivals.mjs` measures the page `packages/dom/bench/page.vue`, 143 rows of 7 elements, in two frameworks that
also run QuickJS and Taffy, beside vue-godot, Blink and WebKit:

- [NSH](https://nsh.dev) 0.11.0: signals and TSX, native views of the system. The page is `nsh/App.tsx`.
- [PocketJS](https://github.com/pocket-nexus/pocketjs) 0.18.0: its own Vue Vapor mode, a core in Rust that draws with
  wgpu. The page is `pocketjs/List.vue`, the host is its `macos-widget`.

React Native is measured on a phone and has [its own page](react-native/README.md).

`shared/plan.ts` is the same for both. It repeats the steps of `test/fixtures/webview-race/page/main.ts`: a cold round, 20
warm rounds, 30 rounds that count, then each step 30 or 40 times at 50 ms, then 5 seconds at rest.

**What is proven.** With `--picture` the scripts write a picture of the page after each step (`work/<name>-<step>.png`). All
six show the right state in both. PocketJS draws only when its picture changes: in the 39 seconds of all changes it
drew 475 frames for 472 changes of the visible part, with one pixel of the window on the screen (`--auto-quit 39` with
`RUST_LOG=info` prints the count). NSH has 1,152 native views, 8 for each of the 143 rows.

## What has to be there

Nothing here downloads anything. `RIVALS_HOME` (`~/.cache/rival-bench` without it) needs:

| folder                   | what                                                                                                                                                          |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `nsh/`                   | the unpacked `nsh-macos-arm64.tar.gz` of the release, so that `nsh/nsh/bin/nsh` is there. `NSH_BIN` names another place                                       |
| `pocketjs/`              | the source of the tag `v0.18.0`, after `bun install --production --frozen-lockfile --ignore-scripts` and `cargo fetch --locked --target aarch64-apple-darwin` |
| `bun/`                   | the program `bun`                                                                                                                                             |
| `rust/`                  | Rust 1.98.1 without rustup: the folders inside the archives `rustc`, `rust-std` and `cargo` of static.rust-lang.org, copied into one                          |
| `cargo/`, `bun-install/` | `CARGO_HOME` and `BUN_INSTALL` for the two commands above                                                                                                     |

The build sets `HOME` and the folders of all tools to places inside `RIVALS_HOME`, and Cargo to offline. `nsh package` would
download the component `macos-linker` at its first use. `NSH_LLD` gives it the same linker from the toolchain of PocketJS.

## What starts and what ends each number

The page writes a line before each step. NSH sends its console to a log file and PocketJS to its error output. `meter.m` is
loaded into both and sees the call that writes the line, so the time of a mark is the moment in which the script wrote it.

| number                                 | NSH                                                                                                                                                                                                   | PocketJS                                                                                           | vue-godot, Blink, WebKit                                                                          |
| -------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| instructions, processor time of a step | all threads of its one process, from the mark before 30 or 40 changes to the mark after them, less the same time at rest, divided by the changes. A mark stands at least 250 ms after the last change | the same                                                                                           | the same with all processes, `webview-race`                                                       |
| memory                                 | `phys_footprint` 500 ms after the first page, at the end of the 5 seconds, and at the end of all                                                                                                      | the same                                                                                           | the same                                                                                          |
| at rest                                | 5 seconds, 1.5 s after a mount                                                                                                                                                                        | the same. It has 60 turns a second also at rest                                                    | the same                                                                                          |
| ms of the main thread                  | the time in which the main thread ran, from the mark of the step to the next mark 50 ms later, less the same time at rest. Layout and script are on another thread, which has its own line            | the same. Script, layout and the calls to the GPU are all on this thread. 50 ms are 3 of its turns | the time on the clock for script, layout and paint, from the page. For vue-godot with its drawing |
| start to first content                 | from the start of the process to the end of the last turn of the main thread that did more than a turn at rest, before the mark `use mounted`                                                         | the same                                                                                           | from the start of the process to the end of the first frame on the main thread                    |
| size of the package                    | `rival.app`                                                                                                                                                                                           | the folder `application`                                                                           | `race.app`. The browsers have none                                                                |

A step also differs in these ways:

- **mount, unmount**: the race makes and removes a Vue app. Here the app stays and `If` or `v-if` makes and removes the list.
  Mount ends when all 143 rows exist. `meter.m` counts the views and layers of NSH after the first mount, and the
  report shows them.
- **theme**: NSH has variables for colors and changes them in its core (`setColorScheme`). PocketJS has none: each element
  with a color gets another class from the script.
- **class, texts, reverse**: the same change of the same data. The steps choose row 72, which is below the visible part.
  The 40 changes at a fixed pace go through all rows.
- **A mount of PocketJS needs more than its 50 ms.** The next step then starts later. No step is left out.

## What is not the same

- **Only `nsh`, `pocketjs` and `pocketjs-solid` make all 143 rows.** The other lines are what the two projects recommend for long
  lists. They answer another question and never stand in the place of the first ones:

  | line             | what it is                                                                                   | rows that exist             |
  | ---------------- | -------------------------------------------------------------------------------------------- | --------------------------- |
  | `nsh`            | `Each` in a plain view that cuts what does not fit                                           | 143                         |
  | `nsh-lazy`       | `Each` in the `Scroll` of NSH, which starts with 32 rows and adds others when they come near | 28 as views                 |
  | `nsh-list`       | `List`, which NSH recommends for data that can grow                                          | 48 as views                 |
  | `pocketjs`       | `v-for` with the mode for Vue Vapor                                                          | 143                         |
  | `pocketjs-solid` | `Key` with Solid, the framework that PocketJS uses by default                                | 143                         |
  | `pocketjs-list`  | `VirtualList`, which PocketJS has for Solid only                                             | those near the visible part |

- **A mount in PocketJS is script.** 94 % of the samples of `pocketjs` are in QuickJS, 26 % of all in its garbage collector: with
  Vue each `View` and each `Text` is a component of its own, 1,573 for the page. Solid needs a third of the time for the same
  2,146 nodes. Its MicroTS mode compiles Vue to Rust, but has no finished host for macOS. It is not measured.
- **The window server draws for NSH.** Core Animation puts the layers together in a process of the system that nobody
  can count for one app. To a smaller part that is also true for WebKit.
- **PocketJS** has no ellipsis, no border on one side, no semibold face (Inter Bold is in its place), no colors as variables and
  no opacity of a group: it multiplies the opacity into each color. It mixes translucent colors in linear light, so they
  are lighter than in a browser: the second text line, the avatar and the lines. Small texts are 1 point lower. Its fonts are pictures that the build makes, so it does
  not shape text at run time.
- **Neither has a cascade or a DOM.** Classes are resolved without selectors, inheritance is limited to text, and a script cannot
  read styles. `::after` is an extra view in both, and the rounded ends of the line below a row are missing in PocketJS.
- **Times**: the milliseconds of NSH and PocketJS do not contain waiting. Those of the others are on the clock.

Less work is not the same as faster work. Compare a number only after the pictures (`--picture`) show the same page.

## The display

The race can run with the display on or off. For the lines with all rows, the instructions of both have
ranges that overlap or lie less than 3 % apart. One time differs:
the main thread of NSH needs 12 ms for an unmount with the display on, and 4 ms with it off.

Never compare a run with `--picture` with one without. In the one that took pictures, a class change in NSH cost 9 million
instructions instead of 2, and rest was not at zero. Nobody has looked for the exact cause.

## The counters are not free

`quiet.m` of the race stands before `getpid`, so that the script of Godot can read its instructions. NSH asks for its process
very often, and each question then cost a look into the environment. With it a change of the theme in NSH took 124 to 132
million instructions, and 116 without; reversing the list took 151 to 160, and 142 without. So `bench-rivals-build.mjs`
builds the library for the rivals without this part. PocketJS gives the same numbers with and without it, within 1 %.

Memory at rest depends on what ran before. After all steps Blink has 182 MB and WebKit 113, and after only a start and five
seconds 142 and 79. `godot-low` can do only the second (`bench-webview.mjs --phases idle`), so compare it with the others there.

## Windows

Both apps would come to the front at their start. `quiet.m` of the race and `meter.m` keep them in the background, without an
icon in the Dock, with one pixel in the corner of the screen. No permission is needed: the pictures are drawn by the app
itself. PocketJS uses the clipboard only after ⌘C, ⌘V and ⌘X, and these scripts send no keys.
