// QuickJS-ng host (the baseline). Functions are JS_NewCFunctionData2 closures
// with an index, as the runtime's binding creates them.
#include "model.h"
#ifndef HOST_ENGINE_NAME
#include "quickjs.h"
#define HOST_ENGINE_NAME "quickjs-ng"
// GC roots for C locals: only PrimJS's tracing GC needs them.
#define HOST_SCOPE(ctx)
#define HOST_ROOT(pointer)
#define HOST_ROOT_CSTRING(ctx, pointer)
#endif

static JSClassID wrapper_class;
static JSValue protos[K_COUNT];
static JSContext *global_context;

static void wrapper_finalizer(JSRuntime *runtime, JSValueConst value) {
	(void)runtime;
	HObj *object = (HObj *)JS_GetOpaque(value, wrapper_class);
	if (object) {
		h_free(object);
	}
}

static JSValue wrap(JSContext *ctx, HObj *object) {
	JSValue value = JS_NewObjectProtoClass(ctx, protos[object->kind], wrapper_class);
	JS_SetOpaque(value, object);
	return value;
}

static HObj *unwrap(JSContext *ctx, JSValueConst value, int kind) {
	HObj *object = (HObj *)JS_GetOpaque(value, wrapper_class);
	if (!object || object->kind != kind) {
		JS_ThrowTypeError(ctx, "wrong native receiver");
		return NULL;
	}
	return object;
}

static void pump_jobs(JSContext *ctx) {
	JSContext *job_context;
	for (;;) {
		int status = JS_ExecutePendingJob(JS_GetRuntime(ctx), &job_context);
		if (status <= 0) {
			if (status < 0) {
				JSValue error = JS_GetException(job_context);
				const char *text = JS_ToCString(job_context, error);
				fprintf(stderr, "job error: %s\n", text ? text : "?");
				exit(1);
			}
			break;
		}
	}
}

static void eval_file(JSContext *ctx, const char *path) {
	size_t length;
	char *source = h_read_file(path, &length);
	JSValue result = JS_Eval(ctx, source, length, path, JS_EVAL_TYPE_GLOBAL);
	free(source);
	if (JS_IsException(result)) {
		JSValue error = JS_GetException(ctx);
		const char *text = JS_ToCString(ctx, error);
		JSValue stack = JS_GetPropertyStr(ctx, error, "stack");
		const char *stack_text = JS_ToCString(ctx, stack);
		fprintf(stderr, "%s: %s\n%s\n", path, text ? text : "?", stack_text ? stack_text : "");
		exit(1);
	}
	JS_FreeValue(ctx, result);
}

static JSValue dispatch(
		JSContext *ctx,
		JSValueConst self,
		int argc,
		JSValueConst *argv,
		int magic,
		JSValueConst *data) {
	(void)magic;
	int32_t id = 0;
	JS_ToInt32(ctx, &id, data[0]);
	HObj *object;
	if (h_is_tree_function(id)) {
		double node = 0, number = 0, extra = NAN;
		const char *text = NULL;
		size_t text_length = 0;
		if (argc > 0 && JS_ToFloat64(ctx, &node, argv[0]) < 0) {
			return JS_EXCEPTION;
		}
		if (argc > 1) {
			if (JS_IsString(argv[1])) {
				text = JS_ToCStringLen(ctx, &text_length, argv[1]);
			} else if (JS_ToFloat64(ctx, &number, argv[1]) < 0) {
				return JS_EXCEPTION;
			}
		}
		if (argc > 2 && !JS_IsUndefined(argv[2]) && JS_ToFloat64(ctx, &extra, argv[2]) < 0) {
			return JS_EXCEPTION;
		}
		double result = h_tree_call(id, node, number, text, text_length, extra);
		if (text) {
			JS_FreeCString(ctx, text);
		}
		return JS_NewFloat64(ctx, result);
	}
	switch (id) {
		case F_now:
			return JS_NewFloat64(ctx, h_now_ms());
		case F_print: {
			const char *text = JS_ToCString(ctx, argv[0]);
			puts(text ? text : "");
			JS_FreeCString(ctx, text);
			return JS_UNDEFINED;
		}
		case F_add: {
			double a, b;
			if (JS_ToFloat64(ctx, &a, argv[0]) < 0 || JS_ToFloat64(ctx, &b, argv[1]) < 0) {
				return JS_EXCEPTION;
			}
			return JS_NewFloat64(ctx, a + b);
		}
		case F_strLen: {
			size_t length;
			const char *text = JS_ToCStringLen(ctx, &length, argv[0]);
			if (!text) {
				return JS_EXCEPTION;
			}
			JS_FreeCString(ctx, text);
			return JS_NewInt32(ctx, (int32_t)length);
		}
		case F_strEcho: {
			size_t length;
			const char *text = JS_ToCStringLen(ctx, &length, argv[0]);
			if (!text) {
				return JS_EXCEPTION;
			}
			HOST_ROOT_CSTRING(ctx, &text);
			JSValue result = JS_NewStringLen(ctx, text, length);
			JS_FreeCString(ctx, text);
			return result;
		}
		case F_makeNode: {
			HObj *node = h_new(K_NODE);
			double x = 0;
			if (argc > 0) {
				JS_ToFloat64(ctx, &x, argv[0]);
			}
			node->v[0] = x;
			return wrap(ctx, node);
		}
		case F_callN: {
			int32_t count = 0;
			JS_ToInt32(ctx, &count, argv[1]);
			double sum = 0;
			for (int32_t index = 0; index < count; index++) {
				JSValue argument = JS_NewInt32(ctx, index);
				JSValue result = JS_Call(ctx, argv[0], JS_UNDEFINED, 1, &argument);
				if (JS_IsException(result)) {
					return result;
				}
				double value;
				JS_ToFloat64(ctx, &value, result);
				JS_FreeValue(ctx, result);
				sum += value;
			}
			return JS_NewFloat64(ctx, sum);
		}
		case F_footprint:
			return JS_NewFloat64(ctx, h_footprint_bytes());
		case F_gc:
			JS_RunGC(JS_GetRuntime(ctx));
			return JS_UNDEFINED;
		case F_live:
			return JS_NewFloat64(ctx, (double)h_live_count);
		case F_heap: {
			JSMemoryUsage usage;
			JS_ComputeMemoryUsage(JS_GetRuntime(ctx), &usage);
			return JS_NewFloat64(ctx, (double)usage.malloc_size);
		}
		case F_evalFile: {
			const char *path = JS_ToCString(ctx, argv[0]);
			eval_file(ctx, path);
			JS_FreeCString(ctx, path);
			return JS_UNDEFINED;
		}
		case F_nodeAddChild: {
			HObj *child;
			if (!(object = unwrap(ctx, self, K_NODE)) || !(child = unwrap(ctx, argv[0], K_NODE))) {
				return JS_EXCEPTION;
			}
			object->children += 1 + (child->children & 0);
			return JS_NewInt32(ctx, object->children);
		}
		case F_nodeGetPose: {
			int32_t bone = 0;
			if (!(object = unwrap(ctx, self, K_NODE)) || JS_ToInt32(ctx, &bone, argv[0]) < 0) {
				return JS_EXCEPTION;
			}
			return wrap(ctx, h_node_pose(object, bone));
		}
		case F_nodeGetName:
			if (!(object = unwrap(ctx, self, K_NODE))) {
				return JS_EXCEPTION;
			}
			return JS_NewStringLen(ctx, "bench", 5);
		case F_nodeGetX:
			if (!(object = unwrap(ctx, self, K_NODE))) {
				return JS_EXCEPTION;
			}
			return JS_NewFloat64(ctx, object->v[0]);
		case F_nodeSetX:
			if (!(object = unwrap(ctx, self, K_NODE)) || JS_ToFloat64(ctx, &object->v[0], argv[0]) < 0) {
				return JS_EXCEPTION;
			}
			return JS_UNDEFINED;
		case F_nodeTransform:
			if (!(object = unwrap(ctx, self, K_NODE))) {
				return JS_EXCEPTION;
			}
			return wrap(ctx, h_node_transform(object));
		case F_xformOrigin:
			if (!(object = unwrap(ctx, self, K_XFORM))) {
				return JS_EXCEPTION;
			}
			return wrap(ctx, h_xform_origin(object));
		case F_xformBasis:
			if (!(object = unwrap(ctx, self, K_XFORM))) {
				return JS_EXCEPTION;
			}
			return wrap(ctx, h_xform_basis(object));
		case F_basisX:
		case F_basisY:
		case F_basisZ:
			if (!(object = unwrap(ctx, self, K_BASIS))) {
				return JS_EXCEPTION;
			}
			return wrap(ctx, h_basis_axis(object, id - F_basisX));
		case F_vecX:
		case F_vecY:
		case F_vecZ:
			if (!(object = unwrap(ctx, self, K_VEC3))) {
				return JS_EXCEPTION;
			}
			return JS_NewFloat64(ctx, object->v[id - F_vecX]);
	}
	return JS_ThrowInternalError(ctx, "unknown native function");
}

int main(int argc, char **argv) {
	double t0 = h_now_ms();
	double footprint_base = h_footprint_bytes();
	if (argc < 3) {
		fprintf(stderr, "usage: host_qjs prelude.js main.js [args]\n");
		return 2;
	}
	JSRuntime *runtime = JS_NewRuntime();
	// The runtime's defaults (project settings): 128 MB heap, 1 MB stack.
	// HOST_MEMORY_LIMIT_MB overrides the heap limit.
	const char *limit = getenv("HOST_MEMORY_LIMIT_MB");
	JS_SetMemoryLimit(runtime, (size_t)(limit ? atoi(limit) : 128) * 1024 * 1024);
	JSContext *ctx = JS_NewContext(runtime);
	global_context = ctx;
#ifdef HOST_PRIMJS
	LEPUS_SetMaxStackSize(ctx, 1024 * 1024);
	LEPUS_NewClassID(&wrapper_class);
#else
	JS_SetMaxStackSize(runtime, 1024 * 1024);
	JS_NewClassID(runtime, &wrapper_class);
#endif
	JSClassDef definition = { .class_name = "NativeWrapper", .finalizer = wrapper_finalizer };
	JS_NewClass(runtime, wrapper_class, &definition);

	HOST_SCOPE(ctx);
	JSValue global = JS_GetGlobalObject(ctx);
	HOST_ROOT(&global);
	JSValue table = JS_NewObject(ctx);
	HOST_ROOT(&table);
	for (int id = 0; id < F_COUNT; id++) {
		JSValue data = JS_NewInt32(ctx, id);
		JS_SetPropertyStr(ctx, table, h_function_names[id],
				JS_NewCFunctionData2(ctx, dispatch, h_function_names[id], 0, 0, 1, &data));
	}
	for (int kind = 1; kind < K_COUNT; kind++) {
		protos[kind] = JS_NewObject(ctx);
		HOST_ROOT(&protos[kind]);
		JS_SetPropertyStr(ctx, table, h_proto_names[kind], JS_DupValue(ctx, protos[kind]));
	}
	JSValue args = JS_NewArray(ctx);
	HOST_ROOT(&args);
	for (int index = 3; index < argc; index++) {
		JS_SetPropertyUint32(ctx, args, (uint32_t)(index - 3), JS_NewString(ctx, argv[index]));
	}
	JS_SetPropertyStr(ctx, table, "args", args);
	JS_SetPropertyStr(ctx, table, "engine", JS_NewString(ctx, HOST_ENGINE_NAME));
	JS_SetPropertyStr(ctx, table, "t0", JS_NewFloat64(ctx, t0));
	JS_SetPropertyStr(ctx, table, "footprintBase", JS_NewFloat64(ctx, footprint_base));
	JS_SetPropertyStr(ctx, global, "__n", table);
	JS_FreeValue(ctx, global);

	eval_file(ctx, argv[1]);
	eval_file(ctx, argv[2]);
	pump_jobs(ctx);
	fflush(stdout);
	return 0;
}
