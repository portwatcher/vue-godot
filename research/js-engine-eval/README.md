# JavaScript engine study for godot-js-runtime

A native harness that embeds several JavaScript engines on macOS arm64 and runs
the same workloads in each, with a native function boundary of the same shape
as the runtime's Godot binding. It is a study, not part of the runtime: nothing
here is built by the repository's scripts or CI.

The written results (in Chinese) are in the program notes
(`js-engine-eval-stop-a.md`); this folder holds what is needed to rerun them.

## Engines and where they come from

Everything is fetched from the official repository or release channel and
pinned by commit or version and SHA-256 (`engines.lock.json`).
`scripts/fetch-engines.sh` downloads into `.vendor/` (git-ignored) and checks
every checksum.

| Engine                       | Source                                                                                                           | Build                                                                                                                            |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| QuickJS-ng 0.15.0 (baseline) | `quickjs-ng/quickjs` v0.15.0, the same archive and checksum as `packages/godot-js-runtime/native/deps.lock.json` | compiled into the host, `clang -O2`                                                                                              |
| PrimJS 4.3.0                 | `lynx-family/primjs` tag 4.3.0                                                                                   | `scripts/build-primjs.sh` (the source list and defines of its gn build for mac arm64: template interpreter snapshot, tracing GC) |
| Hermes and Static Hermes     | `facebook/hermes` branch `260318099.0.0-stable` (Hermes V1 line of React Native), commit pinned                  | CMake Release; a second build with `-DHERMESVM_ALLOW_JIT=1` for the experimental JIT                                             |
| JavaScriptCore               | the macOS system framework                                                                                       | nothing to fetch                                                                                                                 |
| V8 14.6.202.34               | the official Node.js 26.15.0 `darwin-arm64` binary and headers from nodejs.org                                   | `harness/host_v8.cc` is a Node addon only to reach V8's symbols; it creates its own isolate and context                          |

## Layout

- `harness/model.h` — the native side shared by every host: a small object
  model (opaque pointer + finalizer, methods on prototypes, accessors that
  return new wrapped values), a native scene tree for the Vue stub, clock,
  memory footprint.
- `harness/host_*.{c,cc,cpp}` — one host per engine, each with the same native
  function table (`__n`), dispatching on a function id.
- `workloads/prelude.js` — builds `host` and the prototypes from `__n`.
- `workloads/bench-main.js` — the workloads (below).
- `workloads/godot-native-stub.mjs` — `godot` module whose node tree lives in
  native code (one native call per renderer operation, wrappers cached by id).
- `workloads/features.js` — language and library feature probe.
- `calibration/` — the same shapes in the real runtime on official Godot
  (headless), plus the real outline code on a real `Skeleton3D`.

## Workloads

| Group          | What it measures                                                                                                                                                                                                                                                                                                                |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `startup.*`    | engine creation to the first line of the main script; evaluation of each bundle                                                                                                                                                                                                                                                 |
| `boundary.*`   | native calls with number, string and object-handle arguments; string return; property get/set through native accessors; a native function calling back into JS; creating wrapped objects (the shapes of `bench:extension-classes`)                                                                                              |
| `outline.*`    | `shapeOutline` of `@vue-godot/desktop` (`packages/desktop/src/hit-region/shapes.ts` at 10e0e72) for a 50-bone skeleton whose poses come from native calls                                                                                                                                                                       |
| `vue.*`        | the built `@vue-godot/runtime-tscn` renderer with Vue 3.5 on the repository's JavaScript `godot` mock (`scripts/performance-godot-loader.mjs`, the host of `bench:performance`): first render, mount 1000 rows, keyed reverse of 1000 rows, one text patch in a mounted 1000-row tree, mount/unmount cycles, virtual list range |
| `vue_native.*` | the same on `godot-native-stub.mjs`: the tree in native code, as in Godot                                                                                                                                                                                                                                                       |
| `json.*`       | parse and stringify of a 200 kB payload                                                                                                                                                                                                                                                                                         |
| `memory.*`     | process footprint (phys_footprint) above the figure before the engine was created, after GC                                                                                                                                                                                                                                     |

## Rerun

```sh
cd research/js-engine-eval
sh scripts/fetch-engines.sh            # downloads, checks SHA-256
cmake -S .vendor/hermes -B .vendor/hermes-build -DCMAKE_BUILD_TYPE=Release -DHERMES_ENABLE_TEST_SUITE=OFF
cmake --build .vendor/hermes-build --target hermesvm hermes hermesc shermes -j 6     # about 3 min
cmake -S .vendor/hermes -B .vendor/hermes-build-jit -DCMAKE_BUILD_TYPE=Release -DHERMES_ENABLE_TEST_SUITE=OFF -DHERMESVM_ALLOW_JIT=1
cmake --build .vendor/hermes-build-jit --target hermesvm -j 6                         # about 3 min
sh scripts/build-primjs.sh                                                             # 10 s
npm ci --ignore-scripts && (cd ../../packages/runtime-tscn && npx tsc -p .)            # from the repository root
node scripts/build-bundles.mjs
sh scripts/build-hosts.sh
node scripts/run.mjs --processes 6 --samples 12           # writes results/summary.{md,json}
node scripts/run.mjs --processes 2 --samples 12 --settle 1 --out results-settle   # memory after the allocators settle
sh scripts/sizes.sh                                        # stripped arm64 dylib sizes (after cmake --build .vendor/hermes-build --target hermesvmlean)
node scripts/features.mjs                                  # writes results/features.md
node scripts/calibrate.mjs --godot <official Godot 4.8 binary> --addon <addons/godot_js_runtime> --runs 3
# then rename results/calibration.json to calibration-template-debug.json, or to
# calibration-template-release.json after pointing macos.debug of a copy of the
# add-on's .gdextension at the template_release library (the editor binary loads
# the debug entry)
node scripts/report.mjs                                    # tables for the report
```

`run.mjs --engines quickjs-ng,v8` limits the engines.

## Caveats

- The harness boundary is thinner than the runtime's: no Variant conversion,
  no method-bind lookup. `calibration/` measures the same shapes in the real
  runtime to show how much of a call is engine and how much is binding.
- The V8 host runs inside a Node process: memory figures are deltas, and
  "process start to exit" includes Node's own start-up.
- System JavaScriptCore only JITs in a process signed with
  `com.apple.security.cs.allow-jit` (`harness/jit.entitlements`); without it,
  it runs its interpreter only, as in an iOS app.
- PrimJS implements ES2019 (it evaluates `null ?? 5` to `null`); it runs
  bundles lowered to ES2019, and needs a heap limit above the runtime's default
  128 MB for these workloads.
