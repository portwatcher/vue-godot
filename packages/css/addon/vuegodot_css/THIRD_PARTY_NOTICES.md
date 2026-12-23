# Third-party notices

The libraries in `bin/` are part of Vue Godot (https://github.com/portwatcher/vue-godot, MIT) and contain this software.

| Software | Version | License | Text |
|---|---|---|---|
| [taffy](https://github.com/DioxusLabs/taffy) | 0.17.0 | MIT | Below |
| [smallvec](https://github.com/servo/rust-smallvec) | 1.16.7 | MIT, chosen from "MIT OR Apache-2.0" | `licenses/smallvec-MIT.txt` |
| [Rust standard library](https://www.rust-lang.org) and its dependencies | 1.94.0 | MIT OR Apache-2.0, and others | `licenses/rust-standard-library.html`, the notice file of the Rust toolchain |
| [godot-cpp](https://github.com/godotengine/godot-cpp) | The revision in `packages/godot-js-runtime/native/deps.lock.json` | MIT | `licenses/godot-cpp-MIT.md` |

The Android libraries also contain parts of libc++ from the Android NDK (Apache-2.0 with the LLVM exception, which asks
for no notice in compiled programs).

`Cargo.lock` also names crates that are not compiled into the libraries, because taffy uses them only with features that are
off: proc-macro2, quote, serde, serde_core, serde_derive, slotmap, syn, unicode-ident, version_check.

## taffy

Authors, from its `Cargo.toml`: Alice Cecile, Johnathan Kelley, Nico Burns. The published crate has neither a license file
nor a copyright line. It declares the MIT license:

```text
Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated
documentation files (the "Software"), to deal in the Software without restriction, including without limitation the
rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit
persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the
Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE
WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR
COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR
OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
```
