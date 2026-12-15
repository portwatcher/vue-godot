# Upstream: GodotJS

godot-js-runtime (released until 0.0.2 under the name GodotJS) is based on
[GodotJS](https://github.com/godotjs/GodotJS) by huliangjie and the
[GodotJS contributors](https://github.com/godotjs/GodotJS/graphs/contributors),
MIT licence, "Copyright (c) 2024 huliangjie" (full text in
`licenses/GodotJS-MIT.txt`). This file records how the two relate and how we
keep track of GodotJS.

## What this runtime takes from GodotJS

vue-godot ran on GodotJS builds until August 2026: `GodotJS_1.0.0-2`
(`prebuilt_linux_x64_v8`, published 2025-03-17, built from GodotJS `main` for
Godot 4.4) from https://github.com/ialex32x/GodotJS-Build. The exact GodotJS
commit of that build is not recorded. godot-js-runtime then replaced it with
its own GDExtension for unmodified Godot, built on QuickJS-ng and godot-cpp,
and kept these GodotJS conventions:

- the `godot` module that scripts import Godot classes, singletons, enums and
  value types from;
- script classes as the default export of a module;
- a compatibility subset of the `godot-jsb` module: `callable(fn)` and
  `callable(self, fn)` (deprecated in favour of `Callable.create`),
  `to_array_buffer(packed)` (deprecated in favour of
  `PackedByteArray.to_array_buffer()`), `version` and `impl`.

No GodotJS source is compiled into godot-js-runtime. A comparison with GodotJS
`main` at b1d8b3f (2026-06-10) found no shared non-trivial source line in the
runtime, its scripts and the type generator; the only identical lines are Godot
enum declarations that both generate from Godot's API.

## What "keeping in sync" means here

The two projects share no code, so there is nothing to merge. GodotJS is a
Godot engine module with several JavaScript engines (V8, QuickJS,
JavaScriptCore, the browser); godot-js-runtime is a GDExtension with
QuickJS-ng, its own Godot binding and its own script model (`defineScript` from
`godot-js` instead of decorators). Keeping in sync means:

1. **Conventions.** When GodotJS renames, deprecates or changes the meaning of
   anything in the list above, decide whether godot-js-runtime follows, and
   write the decision into the review log below and, if the API changes, into
   the `godot-jsb` compatibility notes of the README.
2. **Godot changes.** GodotJS also runs on new Godot releases. When it fixes a
   problem that comes from Godot itself (for example classes, enums or methods
   that a new Godot moves between classes), check whether godot-js-runtime has
   the same problem.
3. **Credit and licence.** If the GodotJS licence, copyright line or project
   location changes, update `licenses/GodotJS-MIT.txt`,
   `THIRD_PARTY_NOTICES.md` and the credit statements.

## Regular check

The `Upstream GodotJS check` workflow (`.github/workflows/upstream-check.yml`)
runs on the first day of every month and on demand. It lists the GodotJS
releases published after the release named below and opens (or updates) one
issue, "Upstream GodotJS review", with links to them. Without new releases it
does nothing.

To close the issue: read the release notes and the
[GodotJS changelog](https://github.com/godotjs/GodotJS/blob/main/CHANGELOG.md)
for the three points above, add a line to the review log, update the line
below, and close the issue.

Last reviewed upstream release: `v1.1.0.beta1-4.6.1`

## Review log

| Date       | GodotJS release / commit                          | Result                                                                                                                     |
| ---------- | ------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| 2026-12-15 | `v1.1.0.beta1-4.6.1`, `main` b1d8b3f (2026-06-10) | First review: conventions above recorded, no shared source, credit and licence added. The `godot-jsb` subset is unchanged. |
