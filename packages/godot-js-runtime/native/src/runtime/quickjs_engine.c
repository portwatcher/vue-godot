// QuickJS-ng, plus the one thing its public API lacks: the size of the heap
// without a walk over all of it (JS_ComputeMemoryUsage takes as long as a
// garbage collection, and the runtime asks once per frame).
#include "quickjs.c"

#include "godot_js_runtime/runtime/quickjs_engine.h"

size_t godot_js_runtime_heap_size(JSRuntime *runtime) {
	return runtime->malloc_state.malloc_size;
}
