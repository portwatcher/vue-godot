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
├── typings/
├── LICENSE
├── README.md
└── THIRD_PARTY_NOTICES.md
```

The universal ZIP contains debug and release payloads for macOS universal,
Windows x86_64, Linux x86_64, Android arm64/x86_64, iOS device/simulator, and
threaded Web wasm32. A consumer must copy the complete directory; there is no
npm installer, postinstall hook, target downloader, or partial-platform state.

The extension is not `reloadable`: restart the editor after an update of the
add-on or a build of the native library. Godot tracks the objects of a
reloadable extension in a list that all import threads change without a lock,
which corrupts the memory of the editor. Changed scripts still reload in the
running editor.

JavaScript runs only on the thread that started the runtime, the main thread.
On another thread, a method call and a property access of a script instance, a
call of a JavaScript `Callable`, and the load of a script fail with an error.
Other threads may free nodes, scripts and Callables: the main thread releases
their JavaScript values later. Use `call_deferred()` to get back to the main
thread.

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
keys and warns.

## Development

From the repository root:

```bash
npm install
npm run test --workspace=packages/godot-js-runtime
npm run build:native --workspace=packages/godot-js-runtime -- --run-tests
```

`--sanitizers address,undefined` or `--sanitizers thread` instruments the native
build. macOS loads the ThreadSanitizer library only into a copy of Godot that is
signed ad hoc with the entitlement `com.apple.security.get-task-allow`.

Native dependencies are immutable, checksummed pins in `native/deps.lock.json`.
The build uses public GDExtension/godot-cpp APIs and embeds QuickJS-ng.

Cost of the native boundary on an official Godot (headless), optionally next
to another build (runs alternate; `--library release` measures the release
library with the editor binary):

```bash
npm run build:native --workspace=packages/godot-js-runtime -- --target template_release
npm run bench:binding --workspace=packages/godot-js-runtime -- --godot <Godot> --library release \
  --baseline-addon <addons/godot_js_runtime of another build>
```

It measures method calls by argument and result type, property access,
builtins and callbacks, and the native stages of a 50-bone hit-region update
of `@vue-godot/desktop` (recorded outline polygons, `native/tests/fixtures/binding-bench`)
with one `new Vector2` per point and with the batch conversions.

Generated methods of engine classes are called with ptrcall when every
declared argument is given and every argument and the result have a known
native encoding (the encoding godot-cpp uses; methods returning a `RefCounted`
class keep the Variant call); otherwise through Variants with Godot's default
arguments. Method binds of engine classes are resolved once; those of other
GDExtensions' classes on every call, because an editor hot reload replaces
them.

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

godot-js-runtime provides `godot`, `godot-js` and a compatibility subset of
`godot-jsb` to project scripts. TypeScript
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

### Callables

| Constructor                           | Calls                                             |
| ------------------------------------- | ------------------------------------------------- |
| `Callable.create(function)`           | a JavaScript function                             |
| `Callable.create(target, function)`   | a JavaScript function with `target` as its `this` |
| `new Callable(object, 'method_name')` | a method of a Godot object or its script, by name |

`new Callable(object, 'method_name')` works as `Callable(object, "method_name")`
in GDScript: two of them with the same object and name are equal, so
`signal.disconnect(new Callable(node, 'hide'))` removes the connection that
another one made. The object does not need to have the method yet; `is_valid()`
tells. The Callable does not keep the object alive. A value that is not a Godot
object, a freed object or an empty name throws a `TypeError`.

A connection to such a Callable stays when the scripts are loaded again. A
connection to a JavaScript function ends then.

### Batch conversions for packed arrays

Building a `PackedVector2Array` from points with one `new Vector2(...)` per
point crosses the native boundary once per point. The numeric packed arrays
convert from and to typed arrays in one copy instead:

```ts
import { Geometry2D, PackedVector2Array } from 'godot'

const flat = new Float32Array(points.length * 2) // [x0, y0, x1, y1, ...]
points.forEach((p, i) => flat.set([p.x, p.y], i * 2))
const polygon = PackedVector2Array.fromTypedArray(flat)

const merged = Geometry2D.merge_polygons(polygon, other)
const components = merged[0].toFloat32Array() // Float32Array [x0, y0, ...]
```

| API                                   | Classes                                                                                                    | Takes / returns                                                                                               |
| ------------------------------------- | ---------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `PackedXArray.fromTypedArray(values)` | `PackedByteArray`, `PackedInt32Array`, `PackedInt64Array`, `PackedFloat32Array`, `PackedFloat64Array`      | `Uint8Array`/`Uint8ClampedArray`/`Int8Array`, `Int32Array`, `BigInt64Array`, `Float32Array` or `Float64Array` |
|                                       | `PackedVector2Array`, `PackedVector3Array`, `PackedVector4Array`, `PackedColorArray`                       | `Float32Array` or `Float64Array` of flat components; the length must be a multiple of 2, 3 or 4               |
| `packed.toFloat32Array()`             | `PackedFloat32Array`, `PackedVector2Array`, `PackedVector3Array`, `PackedVector4Array`, `PackedColorArray` | a new `Float32Array` of the flat components                                                                   |

A typed array of another element type throws a `TypeError`, a length that is
not a multiple of the component count a `RangeError`. A view (`subarray`) is
read from its offset. `toTypedArray()` keeps its behaviour: typed arrays for
the scalar packed arrays, arrays of wrappers for the vector and color arrays.

## Precompiled bytecode

When `res://dist/app.js.qbc` exists next to `res://dist/app.js`, the runtime
loads the script from that bytecode and does not parse the source. This is so
for CommonJS bundles and for ES modules, also for those that `import()` loads
later. The build step is in `@vue-godot/runtime-tscn/bytecode`; it calls
`GodotJavaScriptRuntimeInfo.compile_bytecode(source, path)`. As at run time, a
`.js` file is CommonJS when it starts with the banner
`/*! godot-js-runtime:format=commonjs */`, and an ES module without it.

The comparison of the source with the bytecode reads the whole source. For a
bundle of some megabytes that is most of the start time. A third argument of
`compile_bytecode` is a short text that the app has in the `.js` file in place
of the source. The option `source: 'omit'` of the build step does this.

The bytecode file names the QuickJS-ng version and commit, the resource path,
and the size and hash of the source. When one of them differs, the runtime
prints a warning and compiles the source. So the `.js` file must stay in the
package. With the full source in it, a runtime update needs a new build only
for the speed. With the short text, it always needs a new build.

QuickJS-ng does not check that bytecode is safe to run. The runtime therefore
reads it only from `res://`. Do not mount resource packs from people that you
do not trust: their scripts already run in your app, and bytecode in them can
also corrupt memory.

Stack traces and source maps work as before. `Function.prototype.toString()`
returns no source text for functions from bytecode.
`GodotJavaScriptRuntimeInfo.get_bytecode_module_count()` says how many modules
used it.

## Promise jobs

Promise jobs (`await`, `.then()`, `queueMicrotask`) run soon after the
JavaScript that made them, and before the frame is drawn:

- **After a timer** (the `timeout` signal of a `Timer` or `SceneTreeTimer`)
  they run at once, as in a browser. The jobs of one timer run before the
  callback of the next timer.
- **After any other signal, `Callable` or script method** they run as a
  deferred call, when Godot has finished what it was doing. Godot may be in
  the middle of a layout, a redraw or a change of the scene tree, where it
  refuses `add_child()` and ignores `queue_sort()` and `queue_redraw()`. It
  also emits many signals in a row there, for example `resized` for each row
  of a list, and one Vue update is enough for all of them.

So a Vue update after a `pressed` signal is visible in the same frame. Jobs
that a constructor or a property accessor of a script made run after the next
call, or at the latest at the end of the frame. Loading a script module runs
all waiting jobs.

`godot_js_runtime/runtime/maximum_promise_jobs_per_frame` (default 10000)
limits the jobs of all calls in one frame together. The rest waits for the end
of the frame, which gets a new allowance and reports a chain that does not
end. A loop such as `for (;;) await null` slows the frames down but does not
stop them.

A rejected Promise that nothing handles prints `Unhandled Promise rejection`.
As in a browser, the runtime looks when all waiting jobs have run, so a
`.catch()` later in the same chain counts as a handler. A handler that comes
after that, for example after a timer, is too late: the message is already
there. A chain that does not end delays the message to the end of the frame,
and what is still unhandled when the project stops is printed then.

## Execution limit

`godot_js_runtime/runtime/execution_timeout_milliseconds` (default 5000; 0
turns it off) stops JavaScript that runs too long, such as an endless loop.
The limit counts JavaScript execution only:

- Time spent inside native calls (Godot methods, property accessors, utility
  functions, `new` of Godot classes) is not counted. JavaScript that Godot
  runs during such a call (a signal callback, a script method) counts again.
- Each run gets the whole limit: a script method that Godot calls (such as
  `_ready` or `_process`), and one drain of the Promise job queue (see
  "Promise jobs"). All the Promise jobs that one drain runs share that one
  limit, so an `async` loop that awaits between short steps
  (`for (;;) { work(); await null }`) cannot hold the frame longer than a
  single call can. JavaScript that runs inside another run, such as
  the jobs drained while a script loads during a call, counts toward that
  call. A `Callable` or signal handler that Godot calls outside such a run has
  no limit.
- A stopped run ends with an uncatchable `InternalError` whose message starts
  with `interrupted` and says how long JavaScript ran, how much native time
  was not counted and which native call took longest. For Promise jobs it
  also says how many jobs the drain ran and how long the interrupted one ran,
  for example
  `interrupted: JavaScript ran for 5001 ms in 6 Promise jobs of one pump (this job: 900 ms), over the 5000 ms limit (godot_js_runtime/runtime/execution_timeout_milliseconds); native calls in these Promise jobs took 6012 ms and were not counted (longest: VueGodotDesktop.keychain_get, 6012 ms). An interrupted Promise job does not continue: code after its await never runs.`
- An interrupted run does not continue. In an `async` function, the code after
  the `await` that was running never runs, and its Promise never settles. The
  Promise jobs that the drain had not reached run in the next one.

A loop that spends almost all of its time blocked in native calls (for
example `while (!done) OS.delay_msec(100)`) is therefore not stopped by the
limit; it freezes the frame like any long native call. Keep waits
asynchronous (signals, `await`, timers).

## Work during a long script

Scripts share the main thread with Godot, so nothing moves while one runs for
long. A GDExtension can go on in the middle of it, for example to draw the next
picture of an animation that needs no script:

```ts
const runtime = ClassDB.instantiate('GodotJavaScriptRuntimeInfo')
runtime.add_busy_listener(new Callable(nativeObject, 'method_name'))
runtime.remove_busy_listener(new Callable(nativeObject, 'method_name'))
```

- The runtime calls it about every millisecond while JavaScript runs. It is not
  called inside a native call or a function of the engine such as `sort()`. Each
  call makes the script longer, so return at once when there is nothing to do.
- Its time does not count toward the execution limit.
- It must be a method of an engine object. No JavaScript can run in the middle
  of JavaScript: what Godot calls in that time (a `Callable`, a signal handler or
  a script method) gets its call after the script, and returns `null` at once.
- It goes with its object, and it stays when the scripts are loaded again.

## HTTP on a thread

`HTTPClient` of Godot works only while a script polls it, so each request takes
time of many frames, most of all while it connects. `GodotJavaScriptHttp` does
the same on a thread of its own, and tells the script when there is something to
read. `fetch()` of `@vue-godot/browser` uses it. The class does not exist on the
Web, where Godot has no sockets.

```ts
const http = ClassDB.instantiate('GodotJavaScriptHttp')
http.connect('changed', new Callable((id, stage, error) => {}))
const id = http.send('example.com', 443, true, HTTPClient.Method.METHOD_GET, '/', ['host: example.com'], new PackedByteArray())
```

| Member | What it does |
| --- | --- |
| `send(host, port, tls, method, path, headers, body)` | Starts a request and returns its number. TLS trusts what `TLSOptions.client()` trusts. |
| `changed(id, stage, error)` | Comes on the main thread. Stage 1: the head is there, and the body can have more bytes. 2: everything is there. 3: it failed, and the object has forgotten it. |
| `get_head(id)` | `[status, headers]`, or an empty array when it is too early. |
| `read(id)` | The bytes of the body since the last call. The thread stops to read when 1 MB waits for the script. |
| `drop(id)` | Forgets a request, and stops it when it still runs. Call it at the end of each request that did not fail. |
| `preconnect(host, port, tls)` | Opens a connection for a request that comes soon. The request also takes it while it still connects. |
| `take_early()` | Static. The object that connects since the start, for the first who asks, and then `null`. |
| `get_connection_count()`, `get_request_count()` | The connections opened so far, and the requests that are not forgotten. |

- Each signal comes in a deferred call of its own, so the promises that it starts
  run before the next one. After 5 ms in a frame the rest waits for the next frame.
- A connection stays open for 30 seconds after its last request. At most 6 are
  open to one origin. When the server closes one just as a request comes,
  the request goes over a new one.
- The thread asks for gzip and unpacks it, unless the request has a `Range` or an
  `Accept-Encoding` header.
- Without requests the thread sleeps.
- The project setting `godot_js_runtime/network/preconnect` is a list of origins,
  such as `https://api.example.com`. The runtime connects to them when the first script
  begins to load, so names, TCP and TLS cost the first requests less time. An
  origin that is in the list three times gets three connections. `fetch()` uses
  them. Do not list a server that the app does not need at the start.

The runtime also decodes UTF-8 for the packages:
`globalThis[Symbol.for('godot-js-runtime.decodeUtf8')]` returns the text of a
`Uint8Array`, or `null` when it is not valid.

## Garbage collection

JavaScript frees most values at once, when the last reference to them goes
away. Values that refer to each other in a circle, which Vue makes for each
component, wait for a garbage collection. There are two kinds:

- **Of the new objects**: it looks only at what JavaScript made since the last
  collection, so its time does not grow with the heap. It takes a few
  milliseconds, and comes when the screen stood still for 250 ms and the heap
  grew by 1 MB, in a frame without JavaScript after 2 MB, and in any frame
  after 4 MB. An object that lives through it counts as old from then on.
- **Of everything**: only this one frees old objects that refer to each other.
  It stops everything while it walks the whole heap, for about 100 ms with a
  heap of 100 MB, and it cannot be split.

The runtime chooses the moment for the second kind:

- **In a long pause**: nothing on the screen changed for 2 seconds, and the heap
  grew by a quarter of the limit below.
- **On a screen that never stops moving** (a 3D character, a video): no
  JavaScript ran for 2 seconds, and the heap grew by half of the limit.
- **At the limit**: when the heap has grown by
  `godot_js_runtime/runtime/garbage_growth_mb` (default 32 MB), or by half of
  its size when that is more, a collection interrupts JavaScript at once.

So the heap is never larger than its size after the last one of everything plus that
growth: an app that keeps 12 MB alive uses at most 44 MB, one that keeps 80 MB
at most 112 MB (with a higher memory limit up to 120 MB). A collection also comes before the heap reaches 7/8 of
`godot_js_runtime/runtime/memory_limit_mb` (default 128 MB), because an
allocation over the memory limit fails without one. A smaller growth limit
saves memory and makes collections during an animation more likely.

`collectGarbage()` from `godot-js` collects at once: call it where a pause does
not matter, for example behind a loading screen.
`GodotJavaScriptRuntimeInfo.get_garbage_collection_info()` returns a
Dictionary with `heap_bytes`, `threshold_bytes` (where the next collection
interrupts JavaScript), `young_collections` and `longest_young_usec` for the
new objects, `idle_collections` and `longest_idle_usec` for everything, and
`forced_collections`. The last one counts the collections at the limit; it
includes one that just interrupted the JavaScript that asks. Several in one
frame count as one.

## GDExtension classes and newer engine API

The `godot` module is built from the pinned Godot 4.8 API
(`native/src/generated`). Everything else that the running engine registers
in `ClassDB` is reflected at run time and behaves like a generated class:

- classes of other GDExtensions in the project (for example the Acme SDK's
  `AcmeCharacter`, or a desktop integration singleton);
- engine classes, methods, properties, signals, constants and enum values
  that are newer than 4.8 when godot-js-runtime runs on a newer Godot.

```ts
import { AcmeCharacter, Node3D } from 'godot'

const character = new AcmeCharacter()
character.configure('https://api.example', 'character-id') // default api_key
character.stream_replies = false // property accessor
character.conversation_created.connect((id: string) => {}) // Signal object
character instanceof Node3D // true

export default class Pet extends AcmeCharacter {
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
methods, constants and `prototype` exist before any instance, but
`Object.keys(Name)` before the first use does not list them). This is so for
the classes of Godot too, because an app uses some dozens of about 1,000. Singletons of such classes
fill on their first property lookup; a singleton object carries the
constants, enums and static methods of its class and of its ancestors (Godot's `IP`
singleton is a platform subclass such as `IPUnix`). A singleton that the
running engine lacks is exported as `null`: an editor singleton outside the
editor, or one that a platform does not have, such as `TextureStreaming` on Web. On the pinned Godot version
generated classes get their members from tables, without `ClassDB`.

On a newer Godot, the static surface of the generated classes stays
complete: every enum, enum value, constant and static method of the pinned
API is on its class, also when Godot moved it to a new base class
(Godot 4.5 moved `StreamPeerTCP.Status` to `StreamPeerSocket`). Enum values
follow the running engine where it lists them (new members, grown `*_MAX`
values). The stock smoke checks all of it on the pinned and on the latest
stable Godot.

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
- Release export templates report `ClassDB` methods by name only. Reflected
  methods then convert arguments dynamically and Godot checks their count and
  types; such methods are also present on both the prototype and the
  constructor, because the static flag is not reported. They are called by
  name, so a GDScript (not JavaScript) attached to the object can override
  them, as with `obj.call()`.

Cost (`npm run bench:extension-classes`, Apple M-series, median of 5 runs):
generated-class calls and object wrapping are unchanged; a reflected method
call costs about the same as a generated one and about half of `obj.call()`;
the first use of a reflected class costs 0.1–0.7 ms of `ClassDB` reflection
once per runtime; runtime start time stays within run-to-run noise.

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
mesh.material_override = new AcmeToonMaterial() // ok: a Material of another extension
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

## Error handling

Failures an application can recover from, such as an unavailable singleton, a
class that cannot be instantiated, or a rejected signal connection, are thrown
as ordinary `Error` or `TypeError` objects. QuickJS-ng does not let JavaScript
catch `InternalError` or out-of-memory errors: they skip `catch` blocks and are
reported by the runtime. Native code must therefore use
`JS_ThrowInternalError` only for broken runtime invariants and
`JS_ThrowPlainError` or `JS_ThrowTypeError` for everything else.

## Compatibility automation

The runtime supports the latest stable Godot minor release only. `godotCpp` in
`native/deps.lock.json` pins godot-cpp and its `apiVersion`, which is also the
minimum Godot version. After a new Godot minor release:

1. Pin a godot-cpp release that has `gdextension/extension_api-<major>-<minor>.json`,
   and set `apiVersion`, `requiredFiles` and `toolchains.androidNdk` (the NDK and
   the Emscripten image in the release workflow match Godot's own builds).
2. Run `node scripts/resolve-latest-godot-stable.mjs --write-catalogs`.
3. Run `npm run bootstrap:native -- --force`, `generate:bindings`, `gen:types`
   and `generate:manifest` in this package.
4. Run `npm run test:scripts`; it lists every hard-coded version that is left.

A Godot patch release needs step 2 and the versions in `.github`.

The scheduled latest-stable workflow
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
