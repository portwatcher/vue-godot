# godot-js-runtime Demo

This is the standalone, non-Vue TypeScript fixture for godot-js-runtime. It demonstrates
lifecycle methods, input-driven movement, an exported
inspector property, a declared signal backed by `Callable`, resource loading,
and a Promise job. A successful headless run prints:

```text
[godot-js-runtime-demo] PHASE6_STANDALONE_DEMO PASS
```

An exported build launched by the platform matrix prints its runtime, official
Godot, and platform identity:

```text
[godot-js-runtime-export] STANDALONE PASS runtime=<version> godot=<stable-version> (official) platform=<platform>
```

Extract the godot-js-runtime release ZIP at this project root, then build TypeScript and
open the project with an official Godot editor:

```bash
npm run build
godot --editor --path .
```

`npm run dev` watches the TypeScript source. godot-js-runtime is installed only by
manually copying the complete `addons/godot_js_runtime` directory; this demo has no Vue
or extension npm dependency.

The checked-in export presets cover macOS universal, Windows x86_64, Linux
x86_64, Android arm64-v8a and x86_64, iOS device/simulator, and threaded Web in
debug and release modes. From the repository root, install the checksummed
official templates and run this demo together with the representative Vue app and
a project with other GDExtensions:

```bash
npm run setup:godot
npm run setup:godot-templates
npm run smoke:platform-exports
npm run smoke:platform-exports -- \
  --release-dir .artifacts/godot-js-runtime/<version>
```

The second run installs every target into fresh staged projects from the
verified universal release ZIP, offline. Web output must be hosted with cross-origin
isolation headers for threads; the automated server in the smoke command does
this. Apple application signing and device provisioning remain the consuming
app's responsibility.
