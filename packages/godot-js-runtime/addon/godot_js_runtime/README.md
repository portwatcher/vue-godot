# godot-js-runtime

godot-js-runtime adds JavaScript and TypeScript project scripting to official Godot by
using a native GDExtension backed by QuickJS-ng.

> **Origin and credits.** godot-js-runtime (released until 0.0.2 under the
> name GodotJS) is based on [GodotJS](https://github.com/godotjs/GodotJS), the
> TypeScript and JavaScript support for Godot 4 by huliangjie and the
> [GodotJS contributors](https://github.com/godotjs/GodotJS/graphs/contributors),
> published under the MIT licence. vue-godot ran on GodotJS builds until August
> 2026; this runtime keeps GodotJS conventions: the `godot` module that scripts
> import Godot classes from, default-exported script classes, and a
> compatibility subset of the `godot-jsb` module. It is a modified, independent
> variant maintained in vue-godot: a GDExtension for unmodified Godot built on
> QuickJS-ng and godot-cpp. It is not the GodotJS project and is not endorsed
> by it, and its 0.0.x versions are not GodotJS versions. Thank you to the
> GodotJS authors and contributors. The GodotJS licence is in
> `licenses/GodotJS-MIT.txt` next to this file; see `THIRD_PARTY_NOTICES.md`.

## Install

1. Download `godot-js-runtime-v<version>.zip` from the matching GitHub release.
2. Extract the ZIP at the root of the Godot project.
3. Confirm that this file exists:
   `addons/godot_js_runtime/godot_js_runtime.gdextension`.
4. Open the project in the supported stable Godot version.

The ZIP includes debug and release libraries for macOS, Windows, Linux,
Android, iOS, and Web. Keep the complete `addons/godot_js_runtime` directory in source
control and in exported project resources.

For a standalone TypeScript project, include the bundled declarations in
`tsconfig.json`:

```json
{
  "files": [
    "addons/godot_js_runtime/typings/index.d.ts",
    "src/main.ts"
  ]
}
```

godot-js-runtime is not installed from npm. Vue Godot is a separate npm package and
works with this manually installed GDExtension.

See the repository README for usage, compatibility, and troubleshooting.
