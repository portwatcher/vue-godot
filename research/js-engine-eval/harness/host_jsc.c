// JavaScriptCore host: the system framework through its public C API.
// JIT tiers on by default; JSC_useJIT=0 in the environment turns them off.
#include "model.h"
#include <JavaScriptCore/JavaScriptCore.h>

// Exported by the framework (JSBasePrivate.h); only used for the steady
// memory figure.
extern void JSSynchronousGarbageCollectForDebugging(JSContextRef);

static JSClassRef classes[K_COUNT];
static JSGlobalContextRef global_context;

static void wrapper_finalize(JSObjectRef object) {
	HObj *native = (HObj *)JSObjectGetPrivate(object);
	if (native) {
		h_free(native);
	}
}

static JSValueRef wrap(JSContextRef ctx, HObj *object) {
	return JSObjectMake(ctx, classes[object->kind], object);
}

static JSValueRef throw_error(JSContextRef ctx, JSValueRef *exception, const char *message) {
	JSStringRef text = JSStringCreateWithUTF8CString(message);
	JSValueRef argument = JSValueMakeString(ctx, text);
	JSStringRelease(text);
	*exception = JSObjectMakeError(ctx, 1, &argument, NULL);
	return JSValueMakeUndefined(ctx);
}

static HObj *unwrap(JSContextRef ctx, JSValueRef value, int kind) {
	if (!JSValueIsObjectOfClass(ctx, value, classes[kind])) {
		return NULL;
	}
	return (HObj *)JSObjectGetPrivate((JSObjectRef)value);
}

// UTF-8 copy of a JS string in a stack buffer when it fits.
typedef struct {
	char stack[256];
	char *data;
	size_t length;
} Utf8;

static void utf8_from(JSContextRef ctx, JSValueRef value, Utf8 *out) {
	JSStringRef string = JSValueToStringCopy(ctx, value, NULL);
	size_t capacity = JSStringGetMaximumUTF8CStringSize(string);
	out->data = capacity <= sizeof(out->stack) ? out->stack : (char *)malloc(capacity);
	out->length = JSStringGetUTF8CString(string, out->data, capacity) - 1;
	JSStringRelease(string);
}

static void utf8_free(Utf8 *value) {
	if (value->data != value->stack) {
		free(value->data);
	}
}

static void eval_file(JSContextRef ctx, const char *path) {
	size_t length;
	char *source = h_read_file(path, &length);
	JSStringRef script = JSStringCreateWithUTF8CString(source);
	JSStringRef url = JSStringCreateWithUTF8CString(path);
	free(source);
	JSValueRef exception = NULL;
	JSEvaluateScript(ctx, script, NULL, url, 1, &exception);
	JSStringRelease(script);
	JSStringRelease(url);
	if (exception) {
		Utf8 text;
		utf8_from(ctx, exception, &text);
		fprintf(stderr, "%s: %s\n", path, text.data);
		exit(1);
	}
}

static JSValueRef dispatch(
		int id,
		JSContextRef ctx,
		JSObjectRef self,
		size_t argc,
		const JSValueRef argv[],
		JSValueRef *exception) {
	HObj *object;
	if (h_is_tree_function(id)) {
		double node = argc > 0 ? JSValueToNumber(ctx, argv[0], exception) : 0;
		double number = 0, extra = NAN;
		Utf8 text = { .data = NULL, .length = 0 };
		if (argc > 1) {
			if (JSValueIsString(ctx, argv[1])) {
				utf8_from(ctx, argv[1], &text);
			} else {
				number = JSValueToNumber(ctx, argv[1], exception);
			}
		}
		if (argc > 2 && !JSValueIsUndefined(ctx, argv[2])) {
			extra = JSValueToNumber(ctx, argv[2], exception);
		}
		double result = h_tree_call(id, node, number, text.data, text.length, extra);
		if (text.data) {
			utf8_free(&text);
		}
		return JSValueMakeNumber(ctx, result);
	}
	switch (id) {
		case F_now:
			return JSValueMakeNumber(ctx, h_now_ms());
		case F_print: {
			Utf8 text;
			utf8_from(ctx, argv[0], &text);
			puts(text.data);
			utf8_free(&text);
			return JSValueMakeUndefined(ctx);
		}
		case F_add:
			return JSValueMakeNumber(ctx, JSValueToNumber(ctx, argv[0], exception) + JSValueToNumber(ctx, argv[1], exception));
		case F_strLen: {
			Utf8 text;
			utf8_from(ctx, argv[0], &text);
			size_t length = text.length;
			utf8_free(&text);
			return JSValueMakeNumber(ctx, (double)length);
		}
		case F_strEcho: {
			Utf8 text;
			utf8_from(ctx, argv[0], &text);
			JSStringRef string = JSStringCreateWithUTF8CString(text.data);
			JSValueRef result = JSValueMakeString(ctx, string);
			JSStringRelease(string);
			utf8_free(&text);
			return result;
		}
		case F_makeNode: {
			HObj *node = h_new(K_NODE);
			node->v[0] = argc > 0 ? JSValueToNumber(ctx, argv[0], exception) : 0;
			return wrap(ctx, node);
		}
		case F_callN: {
			int count = (int)JSValueToNumber(ctx, argv[1], exception);
			JSObjectRef function = (JSObjectRef)argv[0];
			double sum = 0;
			for (int index = 0; index < count; index++) {
				JSValueRef argument = JSValueMakeNumber(ctx, index);
				JSValueRef result = JSObjectCallAsFunction(ctx, function, NULL, 1, &argument, exception);
				if (*exception) {
					return JSValueMakeUndefined(ctx);
				}
				sum += JSValueToNumber(ctx, result, exception);
			}
			return JSValueMakeNumber(ctx, sum);
		}
		case F_footprint:
			return JSValueMakeNumber(ctx, h_footprint_bytes());
		case F_gc:
			JSSynchronousGarbageCollectForDebugging(ctx);
			return JSValueMakeUndefined(ctx);
		case F_live:
			return JSValueMakeNumber(ctx, (double)h_live_count);
		case F_heap:
			return JSValueMakeNumber(ctx, -1048576.0); // no public figure
		case F_evalFile: {
			Utf8 path;
			utf8_from(ctx, argv[0], &path);
			eval_file(ctx, path.data);
			utf8_free(&path);
			return JSValueMakeUndefined(ctx);
		}
		case F_nodeAddChild: {
			HObj *child;
			if (!(object = unwrap(ctx, self, K_NODE)) || !(child = unwrap(ctx, argv[0], K_NODE))) {
				break;
			}
			object->children += 1 + (child->children & 0);
			return JSValueMakeNumber(ctx, object->children);
		}
		case F_nodeGetPose:
			if (!(object = unwrap(ctx, self, K_NODE))) {
				break;
			}
			return wrap(ctx, h_node_pose(object, (int)JSValueToNumber(ctx, argv[0], exception)));
		case F_nodeGetName: {
			if (!(object = unwrap(ctx, self, K_NODE))) {
				break;
			}
			JSStringRef string = JSStringCreateWithUTF8CString("bench");
			JSValueRef result = JSValueMakeString(ctx, string);
			JSStringRelease(string);
			return result;
		}
		case F_nodeGetX:
			if (!(object = unwrap(ctx, self, K_NODE))) {
				break;
			}
			return JSValueMakeNumber(ctx, object->v[0]);
		case F_nodeSetX:
			if (!(object = unwrap(ctx, self, K_NODE))) {
				break;
			}
			object->v[0] = JSValueToNumber(ctx, argv[0], exception);
			return JSValueMakeUndefined(ctx);
		case F_nodeTransform:
			if (!(object = unwrap(ctx, self, K_NODE))) {
				break;
			}
			return wrap(ctx, h_node_transform(object));
		case F_xformOrigin:
			if (!(object = unwrap(ctx, self, K_XFORM))) {
				break;
			}
			return wrap(ctx, h_xform_origin(object));
		case F_xformBasis:
			if (!(object = unwrap(ctx, self, K_XFORM))) {
				break;
			}
			return wrap(ctx, h_xform_basis(object));
		case F_basisX:
		case F_basisY:
		case F_basisZ:
			if (!(object = unwrap(ctx, self, K_BASIS))) {
				break;
			}
			return wrap(ctx, h_basis_axis(object, id - F_basisX));
		case F_vecX:
		case F_vecY:
		case F_vecZ:
			if (!(object = unwrap(ctx, self, K_VEC3))) {
				break;
			}
			return JSValueMakeNumber(ctx, object->v[id - F_vecX]);
	}
	return throw_error(ctx, exception, "wrong native receiver");
}

// The C API has no per-function data: one trampoline per id.
#define H_TRAMPOLINE(name) \
	static JSValueRef cb_##name(JSContextRef ctx, JSObjectRef function, JSObjectRef self, size_t argc, const JSValueRef argv[], JSValueRef *exception) { \
		(void)function; \
		return dispatch(F_##name, ctx, self, argc, argv, exception); \
	}
H_FUNCTIONS(H_TRAMPOLINE)
#define H_ENTRY(name) cb_##name,
static const JSObjectCallAsFunctionCallback trampolines[] = { H_FUNCTIONS(H_ENTRY) };

static void set_property(JSContextRef ctx, JSObjectRef target, const char *name, JSValueRef value) {
	JSStringRef key = JSStringCreateWithUTF8CString(name);
	JSObjectSetProperty(ctx, target, key, value, kJSPropertyAttributeNone, NULL);
	JSStringRelease(key);
}

int main(int argc, char **argv) {
	double t0 = h_now_ms();
	double footprint_base = h_footprint_bytes();
	if (argc < 3) {
		fprintf(stderr, "usage: host_jsc prelude.js main.js [args]\n");
		return 2;
	}
	JSGlobalContextRef ctx = JSGlobalContextCreate(NULL);
	global_context = ctx;
	JSObjectRef table = JSObjectMake(ctx, NULL, NULL);
	for (int id = 0; id < F_COUNT; id++) {
		JSStringRef name = JSStringCreateWithUTF8CString(h_function_names[id]);
		JSObjectSetProperty(ctx, table, name, JSObjectMakeFunctionWithCallback(ctx, name, trampolines[id]), kJSPropertyAttributeNone, NULL);
		JSStringRelease(name);
	}
	for (int kind = 1; kind < K_COUNT; kind++) {
		JSClassDefinition definition = kJSClassDefinitionEmpty;
		definition.className = h_proto_names[kind];
		definition.finalize = wrapper_finalize;
		classes[kind] = JSClassCreate(&definition);
		// Objects of one class share one prototype per context.
		JSObjectRef probe = JSObjectMake(ctx, classes[kind], NULL);
		set_property(ctx, table, h_proto_names[kind], JSObjectGetPrototype(ctx, probe));
	}
	JSValueRef *arguments = (JSValueRef *)calloc((size_t)argc, sizeof(JSValueRef));
	for (int index = 3; index < argc; index++) {
		JSStringRef text = JSStringCreateWithUTF8CString(argv[index]);
		arguments[index - 3] = JSValueMakeString(ctx, text);
		JSStringRelease(text);
	}
	set_property(ctx, table, "args", JSObjectMakeArray(ctx, (size_t)(argc - 3), arguments, NULL));
	const char *jit = getenv("JSC_useJIT");
	JSStringRef engine = JSStringCreateWithUTF8CString(jit && (jit[0] == '0' || jit[0] == 'f') ? "jsc-nojit" : "jsc");
	set_property(ctx, table, "engine", JSValueMakeString(ctx, engine));
	JSStringRelease(engine);
	set_property(ctx, table, "t0", JSValueMakeNumber(ctx, t0));
	set_property(ctx, table, "footprintBase", JSValueMakeNumber(ctx, footprint_base));
	set_property(ctx, JSContextGetGlobalObject(ctx), "__n", table);

	eval_file(ctx, argv[1]);
	// Microtasks drain when the outermost API call returns.
	eval_file(ctx, argv[2]);
	fflush(stdout);
	return 0;
}
