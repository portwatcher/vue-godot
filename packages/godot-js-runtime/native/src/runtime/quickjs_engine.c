// QuickJS-ng, plus what its public API lacks: the size of the heap without a
// walk over all of it (JS_ComputeMemoryUsage takes as long as a garbage
// collection, and the runtime asks once per frame), and a collection of the
// new objects only.
#include "quickjs.c"

#include "godot_js_runtime/runtime/quickjs_engine.h"

size_t godot_js_runtime_heap_size(JSRuntime *runtime) {
	return runtime->malloc_state.malloc_size;
}

void godot_js_runtime_begin_young(JSContext *context, JSValue *marker) {
	JS_FreeValue(context, *marker);
	// The engine adds a new object at the end of its list, so what comes after
	// this one is younger.
	*marker = JS_NewObjectProto(context, JS_NULL);
}

// The steps of JS_RunGC, for the objects with `mark`. A reference from any
// other object keeps its target alive: it stays in the count.
static void young_decref_child(JSRuntime *runtime, JSGCObjectHeader *child) {
	(void)runtime;
	if (JS_GC_MARK(child)) {
		JS_REF_COUNT(child)--;
	}
}

static void young_incref_child(JSRuntime *runtime, JSGCObjectHeader *child) {
	if (JS_GC_MARK(child) && JS_REF_COUNT(child)++ == 0) {
		list_del(&child->link);
		list_add_tail(&child->link, &runtime->gc_obj_list);
	}
}

static void young_restore_child(JSRuntime *runtime, JSGCObjectHeader *child) {
	(void)runtime;
	if (JS_GC_MARK(child)) {
		JS_REF_COUNT(child)++;
	}
}

void godot_js_runtime_collect_young(JSContext *context, JSValue *marker) {
	JSRuntime *runtime = JS_GetRuntime(context);
	struct list_head *const all = &runtime->gc_obj_list;
	struct list_head *const before = &((JSGCObjectHeader *)JS_VALUE_GET_OBJ(*marker))->link;
	struct list_head *link;
	struct list_head *next;
	for (link = before->next; link != all; link = link->next) {
		JS_GC_MARK(list_entry(link, JSGCObjectHeader, link)) = 1;
	}
	for (link = before->next; link != all; link = link->next) {
		mark_children(runtime, list_entry(link, JSGCObjectHeader, link), young_decref_child);
	}
	init_list_head(&runtime->tmp_obj_list);
	for (link = before->next; link != all; link = next) {
		next = link->next;
		if (JS_REF_COUNT(list_entry(link, JSGCObjectHeader, link)) == 0) {
			list_del(link);
			list_add_tail(link, &runtime->tmp_obj_list);
		}
	}
	// What is still counted has an owner elsewhere. It brings back what it
	// refers to, at the end of the same list.
	for (link = before->next; link != all; link = link->next) {
		mark_children(runtime, list_entry(link, JSGCObjectHeader, link), young_incref_child);
	}
	for (link = runtime->tmp_obj_list.next; link != &runtime->tmp_obj_list; link = link->next) {
		mark_children(runtime, list_entry(link, JSGCObjectHeader, link), young_restore_child);
	}
	for (link = before->next; link != all; link = link->next) {
		JS_GC_MARK(list_entry(link, JSGCObjectHeader, link)) = 0;
	}
	gc_free_cycles(runtime);
	godot_js_runtime_begin_young(context, marker);
}
