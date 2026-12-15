# Third-party notices

## GodotJS (origin of this runtime)

- Project: https://github.com/godotjs/GodotJS
- Authors: huliangjie and the GodotJS contributors
  (https://github.com/godotjs/GodotJS/graphs/contributors)
- License: MIT, "Copyright (c) 2024 huliangjie"; the full text is in
  `licenses/GodotJS-MIT.txt` and in every release archive
- Use: godot-js-runtime (released until 0.0.2 under the name GodotJS) is based
  on GodotJS. vue-godot ran on GodotJS builds (`GodotJS_1.0.0-2` from
  https://github.com/ialex32x/GodotJS-Build, built from GodotJS `main` for
  Godot 4.4) until August 2026. This runtime keeps GodotJS conventions: the
  `godot` module that scripts import Godot classes from, default-exported
  script classes, and a compatibility subset of the `godot-jsb` module
  (`callable`, `to_array_buffer`, `version`, `impl`). It is a modified,
  independent variant maintained in vue-godot; it compiles no godot-js-runtime source
  and is not the GodotJS project nor endorsed by it. Its 0.0.x versions are not
  GodotJS versions.

Thank you to the GodotJS authors and contributors.

## Pinned build dependencies

godot-js-runtime pins the following upstream projects. Source archive
hashes and complete commits are recorded in `native/deps.lock.json`.

### godot-cpp

- Project: https://github.com/godotengine/godot-cpp
- Revision: `e4b7c25e721ce3435a029087e3917a30aa73f06b`
- License: MIT
- Use: compiled Godot 4.4 GDExtension C++ bindings

The upstream copyright and MIT license are retained in the bootstrapped source
tree and must be included in source and binary release archives.

### QuickJS-ng

- Project: https://github.com/quickjs-ng/quickjs
- Revision: `433941b99fb3c5e7f98b7ebd78727972bcf467ee` (`v0.15.0`)
- License: MIT
- Use: embedded JavaScript engine compiled into the native runtime

The upstream copyright and MIT license are retained in the bootstrapped source
tree and must be included in source and binary release archives.

### SCons

- Project: https://www.scons.org/
- Version: `4.8.1`
- License: MIT
- Use: build-time tool only; not linked or shipped as a runtime dependency

The exact universal Python wheel is checksum-pinned and installed into an
ignored local build environment.
