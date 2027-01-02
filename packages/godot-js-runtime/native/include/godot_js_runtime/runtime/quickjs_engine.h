#ifndef GODOT_JS_RUNTIME_QUICKJS_ENGINE_H
#define GODOT_JS_RUNTIME_QUICKJS_ENGINE_H

#include "quickjs.h"

#ifdef __cplusplus
extern "C" {
#endif

// The bytes that the garbage collection threshold and the memory limit count.
size_t godot_js_runtime_heap_size(JSRuntime *runtime);

// From now on, all objects that exist are old. `marker` is the runtime's own
// object between the old and the young ones, JS_UNDEFINED at first. Call this
// at the start and after each JS_RunGC, and free the marker before the context.
void godot_js_runtime_begin_young(JSContext *context, JSValue *marker);

// Frees the young objects that only refer to each other. The time grows with
// the number of young objects, not with the heap. The others become old: a
// circle with an old object waits for JS_RunGC.
void godot_js_runtime_collect_young(JSContext *context, JSValue *marker);

#ifdef __cplusplus
}
#endif

#endif // GODOT_JS_RUNTIME_QUICKJS_ENGINE_H
