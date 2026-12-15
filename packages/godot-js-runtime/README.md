# godot-js-runtime native source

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
> `licenses/GodotJS-MIT.txt`; see `THIRD_PARTY_NOTICES.md`.

This private workspace builds the godot-js-runtime GDExtension. It is repository build
infrastructure and is deliberately not publishable to npm.

Users install godot-js-runtime by downloading `godot-js-runtime-v<version>.zip` from a GitHub
release and extracting it at the root of a Godot project. The public add-on
layout is:

```text
addons/godot_js_runtime/
├── godot_js_runtime.gdextension
├── manifest.json
├── bin/
├── licenses/
├── LICENSE
├── README.md
└── THIRD_PARTY_NOTICES.md
```

The universal ZIP contains debug and release payloads for macOS universal,
Windows x86_64, Linux x86_64, Android arm64/x86_64, iOS device/simulator, and
threaded Web wasm32. A consumer must copy the complete directory; there is no
npm installer, postinstall hook, target downloader, or partial-platform state.

How godot-js-runtime relates to GodotJS, and how we keep track of it:
[UPSTREAM.md](./UPSTREAM.md).

### From GodotJS 0.0.x

godot-js-runtime 0.0.1 and 0.0.2 were released under the name GodotJS, in
`addons/godotjs`. The add-on is the same; its names changed:

| Before (GodotJS 0.0.x)                        | Now (godot-js-runtime)                                           |
| --------------------------------------------- | ---------------------------------------------------------------- |
| `addons/godotjs/godotjs.gdextension`          | `addons/godot_js_runtime/godot_js_runtime.gdextension`           |
| `libgodotjs.<platform>.<target>.<arch>`       | `libgodot_js_runtime.<platform>.<target>.<arch>`                 |
| project settings `godotjs/runtime/*`          | `godot_js_runtime/runtime/*`                                     |
| console markers `[godotjs] …`                 | `[godot-js-runtime] …`                                           |
| release `godotjs-v<version>-godot-<godot>`    | `godot-js-runtime-v<version>-godot-<godot>`                      |
| bundle banner `/*! godotjs:format=commonjs */` | `/*! godot-js-runtime:format=commonjs */`; the old one stays valid |

Unchanged: the `godot`, `godot-js` and `godot-jsb` modules, script files
(`.js`, `.mjs`, `.cjs`) and `defineScript`, and the `GodotJavaScriptRuntimeInfo`
class.

To migrate a project:

1. Extract the godot-js-runtime ZIP at the project root (it creates
   `addons/godot_js_runtime`).
2. Run `npx vue-godot integrate --migrate-runtime` (add `--yes` to skip the
   question). It renames the `[godotjs]` settings section, points
   `.godot/extension_list.cfg` and export preset filters at the new folder, and
   deletes `addons/godotjs`. It never installs or moves binaries.
   `npx vue-godot doctor` lists what is left.

godot-js-runtime refuses to start while `addons/godotjs` is still in the
project, because Godot would load both and register the JavaScript language
twice. Until the settings are renamed it reads the old `godotjs/runtime/*`
keys and warns (0.1.x only).

## Development

From the repository root:

```bash
npm install
npm run test --workspace=packages/godot-js-runtime
npm run build:native --workspace=packages/godot-js-runtime -- --run-tests
```

Native dependencies are immutable, checksummed pins in `native/deps.lock.json`.
The build uses public GDExtension/godot-cpp APIs and embeds QuickJS-ng.

Build all platform payloads in CI, then assemble the universal release:

```bash
npm run build:release --workspace=packages/godot-js-runtime
npm run package:release --workspace=packages/godot-js-runtime
npm run verify:release --workspace=packages/godot-js-runtime
```

Release packaging writes `godot-js-runtime-v<version>.zip`, `godot-js-runtime-manifest.json`,
`PROVENANCE.json`, and `SHA256SUMS`. Verification checks architecture, exported
entry point, dependency closure, GDExtension feature mappings, licensing,
checksums, and the complete debug/release platform matrix.

## Runtime modules

godot-js-runtime provides `godot` and `godot-js` to project scripts. TypeScript
declarations are maintained in `packages/cli/templates/typings` so Vue Godot's
npm CLI can generate project types without treating the native extension as an
npm dependency. The standalone demo in `apps/godot-js-runtime-demo` exercises the
same modules without Vue.

### Plain JavaScript data

Godot returns `Array`, `Dictionary`, `StringName`, `NodePath` and packed
arrays as wrappers. `toPlain()` on an `Array` or `Dictionary` returns plain
JavaScript data, deeply:

```ts
import { Dictionary, JSON } from 'godot'

const save = JSON.parse_string(text) as Dictionary
const data = save.toPlain() // { player: { name: 'Ada', items: ['key'] } }
const back = new Dictionary(data) // nested Dictionary / Array again
```

| Godot value                         | `toPlain()` result                                             |
| ----------------------------------- | -------------------------------------------------------------- |
| `Array`, packed arrays              | JavaScript array                                               |
| `Dictionary`                        | plain object; keys in their Godot string form (`7` → `"7"`)    |
| `StringName`, `NodePath`            | string                                                         |
| `null`, bool, int, float, `String`  | unchanged                                                      |
| value types (`Vector2`, `Color`, …) | unchanged wrapper                                              |
| objects (`Node`, `Resource`, …)     | unchanged wrapper                                              |

Keys become own properties, so a `"__proto__"` key stays data. A container that
holds itself throws a `RangeError` at the nesting limit (64). The other way,
plain arrays and objects become `Array` and `Dictionary` in `new Array(...)`,
`new Dictionary(...)` and wherever a Godot API takes a Variant.

## GDExtension classes and newer engine API

The `godot` module is built from the pinned Godot 4.4.1 API
(`native/src/generated`). Everything else that the running engine registers
in `ClassDB` is reflected at run time and behaves like a generated class:

- classes of other GDExtensions in the project (for example the Npcify SDK's
  `NpcifyCharacter`, or a desktop integration singleton);
- engine classes, methods, properties, signals, constants and enum values
  that are newer than 4.4.1 when godot-js-runtime runs on a newer Godot.

```ts
import { NpcifyCharacter, Node3D } from 'godot'

const character = new NpcifyCharacter()
character.configure('https://api.example', 'character-id') // default api_key
character.stream_replies = false // property accessor
character.conversation_created.connect((id: string) => {}) // Signal object
character instanceof Node3D // true

export default class Pet extends NpcifyCharacter {
  // script base class
  configure(baseUrl: string, characterId: string, apiKey = '') {
    super.configure(baseUrl, characterId, apiKey) // native method
  }
}
```

| Form                                                     | Behaviour                                                                                                                                                                                                                                        |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `import { Name } from 'godot'` / `require('godot').Name` | Every `ClassDB` class and engine singleton registered when the JavaScript runtime starts. A singleton is exported as the object (`import { VueGodotDesktop } from 'godot'`; `Engine.get_singleton('VueGodotDesktop')` returns the same wrapper). |
| `new Name()`                                             | `ClassDB.instantiate`; non-instantiable classes throw a `TypeError`.                                                                                                                                                                             |
| Methods                                                  | Direct members with argument conversion from the `ClassDB` argument types and Godot's default arguments. Static methods are on the constructor; constructors inherit the static members of their parent class.                                   |
| Properties                                               | Accessors (`get_named`/`set_named`); a property without a setter is read-only.                                                                                                                                                                   |
| Signals                                                  | The same `Signal` objects as generated classes (`connect`, `emit`, `as_promise`).                                                                                                                                                                |
| Constants and enums                                      | On the constructor (`Name.SOME_CONSTANT`, `Name.Mood.MOOD_CALM`) and on singleton objects.                                                                                                                                                       |
| `instanceof`, `Name.is_instance(value)`                  | Real class chain, through to the first generated ancestor.                                                                                                                                                                                       |
| `extends Name` in a script                               | Supported; `super.method()` calls the native method, also when the script overrides it.                                                                                                                                                          |
| Freed objects                                            | Access throws a JavaScript `ReferenceError`.                                                                                                                                                                                                     |

Members are filled on first use, per class: when an object of the class (or
a subclass) is wrapped, when the class is constructed or extended, or on the
first lookup of a member that the constructor does not have yet (so static
methods and constants exist before any instance). Singletons of such classes
fill on their first property lookup; a singleton object carries the
constants and enums of its class and of its ancestors (Godot's `IP`
singleton is a platform subclass such as `IPUnix`). On Godot 4.4.x nothing
extra runs for generated classes.

On a newer Godot, the static surface of the generated classes stays
complete: every enum, enum value, constant and static method of the pinned
4.4.1 API is on its class, also when Godot moved it to a new base class
(Godot 4.5 moved `StreamPeerTCP.Status` to `StreamPeerSocket`). Enum values
follow the running engine where it lists them (new members, grown `*_MAX`
values). The stock smoke checks all of it on 4.4.1 and on the latest stable
Godot.

Limits:

- Newer Variant built-in methods (for example new `Vector3` methods), utility
  functions and global enums are not reflected: GDExtension offers no
  run-time listing for them. `vue-godot gen-types` declares only the pinned
  versions of these, and newer global enums as type names only.
- A GDExtension loaded after the JavaScript runtime started (an add-on added
  while the editor runs) is exported from `godot` after the runtime restarts;
  its objects are still wrapped with their full class meanwhile. After an
  editor hot reload of another GDExtension, new members appear when the
  JavaScript runtime restarts.
- On Godot 4.4, which reports no method hashes, reflected methods are called
  by name. A GDScript (not JavaScript) attached to the object can then
  override them, as with `obj.call()`.
- Release export templates report `ClassDB` methods by name only. Reflected
  methods then convert arguments dynamically and Godot checks their count and
  types; such methods are also present on both the prototype and the
  constructor, because the static flag is not reported.

Cost (`npm run bench:extension-classes`, Apple M-series, median of 5 runs):
generated-class calls and object wrapping are unchanged; a reflected method
call costs about the same as a generated one and about half of `obj.call()`;
the first use of a reflected class costs 0.1–0.7 ms of `ClassDB` reflection
once per runtime; runtime start time stays within run-to-run noise on 4.4.1
and on 4.8.

Godot wrappers also carry Vue's `markRaw` marker, so `ref()`, `reactive()` and
template refs hold them unchanged (see [runtime renderer
support](../../docs/runtime.md#godot-objects-in-vue-state)).

### Object-typed values

Object-typed properties and arguments, of generated and reflected classes,
accept the declared class and all its subclasses, including classes of other
GDExtensions; objects of other classes throw a `TypeError`. Godot's API spells
some property types as inspector hints: a class list such as
`BaseMaterial3D,ShaderMaterial` for `GeometryInstance3D.material_override`,
or `24/17:Font` for the elements of `Font.fallbacks`. godot-js-runtime checks such a
property against the nearest common ancestor of the listed classes
(`Material`), which is the type that Godot's setter takes:

```ts
mesh.material_override = new StandardMaterial3D() // ok
mesh.material_override = new NpcifyToonMaterial() // ok: a Material of another extension
mesh.material_override = null // ok
mesh.material_override = new Node() // TypeError: ... expected Material
font.fallbacks = otherFont.fallbacks // typed arrays take Godot arrays and JS arrays
```

The generated TypeScript declarations keep the inspector list
(`material_override: BaseMaterial3D | ShaderMaterial`); for another `Material`
subclass call the setter method (`set_material_override(material)`), which is
typed with the setter's class.

### Test GDExtensions

`npm run build:native -- --fixtures` also builds two small GDExtensions from
the pinned godot-cpp (`native/tests/extension_fixture`, output in
`native/bin/fixtures`). `npm run smoke:native` loads them next to godot-js-runtime in
`native/tests/fixtures/stock-extension` and checks the contract above on the
selected Godot, plus `gen-types` for a two-extension project. The export smoke
application `extensions` ships both libraries on macOS, Windows, Linux,
Android and Web (debug and release). iOS is not covered: the fixtures would
need static XCFrameworks linked into the Xcode export.

## Compatibility automation

Godot 4.4.1 is the minimum ABI floor. The scheduled latest-stable workflow
resolves the newest official stable Godot release, validates checksums for the
editor and export templates, builds and tests every target, runs stock-editor
and exported-application gates, and publishes a new godot-js-runtime compatibility
release only after every required gate passes.

The installer uses the universal macOS editor when available. For releases
such as Godot 4.8, discovery verifies both the Apple Silicon and Intel archives
and the installer selects the host architecture. Setup preserves executable
permissions and allows up to three minutes for a macOS version probe so
Rosetta can translate a new Intel editor. The godot-js-runtime framework and release
ZIP remain universal. The export tests unpack the release into each
staged project using PowerShell and .NET on Windows or `unzip` on Unix.

Godot 4.8's [iOS simulator template](../../docs/platforms/ios.md#godot-48-simulator)
requires an extra x86_64 AccessKit library. The export test verifies the
upstream archive, uses it only for affected simulator links, and records the
library checksum in `launch.simulatorLink.supplementalAccessKit`. The device
build and the distributed godot-js-runtime ZIP stay unchanged.

The [daily workflow](../../.github/workflows/godot-latest-stable.yml) runs at
05:17 UTC. Discovery failures open a tracking issue that closes on recovery.
An existing compatibility release skips the expensive checks unless a manual
run requests `verify_existing`. A missing release is published after the
checks pass, including on manual runs.

GitHub can [disable schedules after 60 days of repository inactivity](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/disable-and-enable-workflows).
If scheduled runs stop, check the workflow state from outside GitHub Actions.
For `disabled_inactivity`, restore the schedule and catch up on missed releases
from a checkout of this repository.

```sh
gh workflow enable godot-latest-stable.yml
gh workflow run godot-latest-stable.yml --ref develop
```

See the repository [compatibility matrix](../../docs/compatibility.md) and
[platform guides](../../docs/platforms) for current evidence and limitations.
