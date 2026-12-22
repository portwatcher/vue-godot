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
- Revision: `7d69bf214ce5f4bd2a75ce9047f606bdd536e679`
- License: MIT
- Use: compiled Godot 4.8 GDExtension C++ bindings

The upstream copyright and MIT license are retained in the bootstrapped source
tree and must be included in source and binary release archives.

### QuickJS-ng

- Project: https://github.com/quickjs-ng/quickjs
- Revision: `d7215b0ad3fc2c562e8317fd9bca058fd4863804` (`v0.18.0`)
- License: MIT
- Use: embedded JavaScript engine compiled into the native runtime

The upstream copyright and MIT license are retained in the bootstrapped source
tree and must be included in source and binary release archives.

#### Unicode data tables

QuickJS-ng compiles in tables derived from the Unicode Character Database, which
are distributed under the following license:

```text
UNICODE LICENSE V3

COPYRIGHT AND PERMISSION NOTICE

Copyright © 1991-2026 Unicode, Inc.

NOTICE TO USER: Carefully read the following legal agreement. BY
DOWNLOADING, INSTALLING, COPYING OR OTHERWISE USING DATA FILES, AND/OR
SOFTWARE, YOU UNEQUIVOCALLY ACCEPT, AND AGREE TO BE BOUND BY, ALL OF THE
TERMS AND CONDITIONS OF THIS AGREEMENT. IF YOU DO NOT AGREE, DO NOT
DOWNLOAD, INSTALL, COPY, DISTRIBUTE OR USE THE DATA FILES OR SOFTWARE.

Permission is hereby granted, free of charge, to any person obtaining a
copy of data files and any associated documentation (the "Data Files") or
software and any associated documentation (the "Software") to deal in the
Data Files or Software without restriction, including without limitation
the rights to use, copy, modify, merge, publish, distribute, and/or sell
copies of the Data Files or Software, and to permit persons to whom the
Data Files or Software are furnished to do so, provided that either (a)
this copyright and permission notice appear with all copies of the Data
Files or Software, or (b) this copyright and permission notice appear in
associated Documentation.

THE DATA FILES AND SOFTWARE ARE PROVIDED "AS IS", WITHOUT WARRANTY OF ANY
KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF
MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT OF
THIRD PARTY RIGHTS.

IN NO EVENT SHALL THE COPYRIGHT HOLDER OR HOLDERS INCLUDED IN THIS NOTICE
BE LIABLE FOR ANY CLAIM, OR ANY SPECIAL INDIRECT OR CONSEQUENTIAL DAMAGES,
OR ANY DAMAGES WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS,
WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION,
ARISING OUT OF OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THE DATA
FILES OR SOFTWARE.

Except as contained in this notice, the name of a copyright holder shall
not be used in advertising or otherwise to promote the sale, use or other
dealings in these Data Files or Software without prior written
authorization of the copyright holder.
```

### SCons

- Project: https://www.scons.org/
- Version: `4.8.1`
- License: MIT
- Use: build-time tool only; not linked or shipped as a runtime dependency

The exact universal Python wheel is checksum-pinned and installed into an
ignored local build environment.
