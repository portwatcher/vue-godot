# Third-party notices

The libraries in `bin/` are part of Vue Godot (https://github.com/portwatcher/vue-godot, MIT) and contain this software.

| Software | Version | License | Text |
|---|---|---|---|
| [taffy](https://github.com/DioxusLabs/taffy) | 0.17.0 | MIT | `licenses/taffy-MIT.txt`, from the tag `v0.17.0`: the crate has no license file |
| [smallvec](https://github.com/servo/rust-smallvec) | 1.16.7 | MIT, chosen from "MIT OR Apache-2.0" | `licenses/smallvec-MIT.txt` |
| [Rust standard library](https://www.rust-lang.org) and its dependencies | 1.94.0 | MIT OR Apache-2.0, and others | `licenses/rust-standard-library.html`, the notice file of the Rust toolchain |
| [godot-cpp](https://github.com/godotengine/godot-cpp) | The revision in `packages/godot-js-runtime/native/deps.lock.json` | MIT | `licenses/godot-cpp-MIT.md` |

The Android libraries also contain parts of libc++ from the Android NDK (Apache-2.0 with the LLVM exception, which asks
for no notice in compiled programs). The Windows libraries contain parts of the Visual C++ runtime of Microsoft, which its license
allows in compiled programs.

`Cargo.lock` also names crates that are not compiled into the libraries, because taffy uses them only with features that are
off: proc-macro2, quote, serde, serde_core, serde_derive, slotmap, syn, unicode-ident, version_check.
