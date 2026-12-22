#ifndef GODOT_JS_RUNTIME_QUICKJS_ENGINE_H
#define GODOT_JS_RUNTIME_QUICKJS_ENGINE_H

#include "quickjs.h"

#ifdef __cplusplus
extern "C" {
#endif

// The bytes that the garbage collection threshold and the memory limit count.
size_t godot_js_runtime_heap_size(JSRuntime *runtime);

#ifdef __cplusplus
}
#endif

#endif // GODOT_JS_RUNTIME_QUICKJS_ENGINE_H
