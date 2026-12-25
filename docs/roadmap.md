# Roadmap Decisions

This document records long-term decisions: what was built after an evaluation
and what is deferred, with the reason to look at it again. The
[compatibility matrix](./compatibility.md) remains the source of truth for
current support.

## Built, Still A Prototype

These were deferred until 2026-12 and exist now. Interfaces, known gaps, and
platforms can still change. `@vue-godot/css` is on npm; `@vue-godot/dom` is not
published yet.

| Area          | Current state                                                                                                                                                                                                                                                           | Open before it stops being a prototype                                                                                                                                                                               |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Layout engine | Built with Taffy, not Yoga: [the reasons](./css-engine.md#choice-of-the-layout-library-taffy). The native add-on of `@vue-godot/css` lays out flex, grid, block, and inline content in Rust. `@vue-godot/html` does not use it: `<Div>` still maps to Godot containers. | The add-on exists for macOS, Windows x64 and Android. No layout time comes from a phone yet. Floats and bidirectional text are missing.                                                                              |
| CSS compiler  | Built. `compileCss()` turns the final CSS (Tailwind, daisyUI, compiled `<style scoped>`) into a rule table at build time; the add-on does cascade, `var()`, media and container queries, transitions, and paint. It does not translate CSS to Godot themes.             | The [known gaps](./css-engine.md#known-gaps-of-the-prototype), and the mapping of roles, names, and states to Godot's accessibility tree, which is only designed. No Vite plugin: the app calls the compiler itself. |
| DOM for Vue   | Built. `@vue-godot/dom` runs the unchanged `vue` package on a [DOM subset](./dom.md#dom-members) over the CSS engine. Vue Router and the client bundle of a small Nuxt app run on it without an adapter.                                                                | It needs the CSS add-on, so it has the same platforms. `vue-godot create` has no template for it. Missing DOM members are listed in the design document.                                                             |

## In Progress

Work that has started and is not in a release. A row moves to the compatibility
matrix when it ships.

| Area                                      | Goal                                                                                                                                                                                                                                     | Done when                                                                                                       |
| ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| WebRTC                                    | `RTCPeerConnection`, data channels, received H.264 video and Opus audio, and a sent microphone, in an optional package with a native add-on. It also brings a standard `MediaStream` and `<video>` with `srcObject` to `@vue-godot/dom`. | A call with a browser works through TURN over UDP, TCP, and TLS on macOS and Android, then on Windows x64.      |
| Vapor mode of Vue 3.6                     | A build option of `@vue-godot/dom` that compiles an app without a virtual DOM. It does not apply to `@vue-godot/runtime-tscn`, because Vapor has no interface for other renderers.                                                       | The option is in a release. It becomes the default only after Vue 3.6 is stable and a phone has shown the gain. |
| Speed of the CSS engine against a WebView | The same Vue page is measured on this engine, Blink, and WebKit: start, mount, style, layout, single updates, memory, and size.                                                                                                          | No measured step is slower than in a WebView, or the reason is documented.                                      |
| CSS engine on Windows x64                 | The add-on of `@vue-godot/css` for desktop apps on Windows. CI builds it, compares pages with Chrome and sends real input events.                                                                                                        | A release of the add-on has the Windows x64 libraries.                                                          |
| Desktop behavior of web pages             | Cursor shapes, scroll bars, text selection, context menus, and a document for each window.                                                                                                                                               | A web page in a desktop window has the pointer and keyboard behavior that people expect from a browser.         |

Other web standards are considered in this order: Web Audio, clipboard and
drag-and-drop events, then Canvas 2D. Service workers, WebGL, WebGPU, and
WebAssembly are not planned, because Godot or QuickJS-ng has no sensible backend
for them.

## Runtime Expansion Decisions

| Area                              | Current decision                                                                                                                                                                                                                                                                                                                                  | Revisit trigger                                                                                                                                                    |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Additional JavaScript engines     | Defer. QuickJS-ng is the sole embedded engine of godot-js-runtime. A bundle can be compiled to bytecode at build time, which takes the parser out of the start.                                                                                                                                                                                   | Revisit only after a released workload demonstrates a measured requirement that cannot be met by optimizing the pinned QuickJS-ng implementation.                  |
| Additional artifact architectures | Defer. The release matrix of godot-js-runtime is 14 debug/release targets across macOS universal, Windows x86_64, Linux x86_64, Android arm64-v8a/x86_64, iOS device/simulator, and threaded Web wasm32. The optional add-ons cover less: `vuegodot_css` macOS, Windows x64 and Android, `vuegodot_desktop` macOS and Windows x64, `vuegodot_android` Android. | Add a target when official Godot export support, a reproducible toolchain, release hardware or runner coverage, and a real consumer requirement are all available. |

## Ecosystem Decisions

| Area                    | Current decision                                                                                                                                                                                                                          | Revisit trigger                                                                                                                             |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| Vue ecosystem adapters  | Defer. Libraries that need a DOM run on `@vue-godot/dom` as far as its subset goes. Libraries without DOM access, such as Vue Router with the in-memory history, also run on `@vue-godot/runtime-tscn`. No adapter package is maintained. | Revisit for a specific library that has clear value on Godot nodes, once a demo or user app proves the integration pattern.                 |
| Plugin marketplace/list | Defer. Three first-party add-ons exist (`vuegodot_desktop`, `vuegodot_android`, `vuegodot_css`), and `@vue-godot/device` defines the adapter contracts for others. This project tracks no third-party plugins yet.                        | Revisit after multiple maintained third-party adapters pass app-level device validation.                                                    |
| Devtools integration    | Defer. Current diagnostics, source maps, runtime warnings, fixture apps, and smoke tests are the SDK quality baseline. Generated apps build with `__VUE_PROD_DEVTOOLS__` off.                                                             | Revisit if debugging large Vue Godot apps repeatedly requires component-tree inspection, event tracing, or time-travel style state tooling. |
| SSR/static pre-render   | Defer. Godot owns runtime rendering, resources, scene setup, and platform exports. `@vue-godot/dom` mounts client bundles only; hydration of server HTML is not tested.                                                                   | Revisit only if a product needs build-time scene/UI snapshots, web export pre-rendering, or server-authored UI payloads.                    |

These decisions keep the SDK focused on native runtime reliability, documented
compatibility, and real app examples.
