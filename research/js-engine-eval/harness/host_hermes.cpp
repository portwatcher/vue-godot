// Hermes host through JSI, Hermes's public embedding API (the one React
// Native uses). Wrapped objects carry their native pointer as NativeState
// (freed when the object is collected). HERMES_JIT=1 turns on the JIT of a
// VM built with HERMESVM_ALLOW_JIT.
//
// Built with -DSTATIC_HERMES, the same host runs JavaScript that shermes
// compiled ahead of time to native code: evalFile(path) then runs the SHUnit
// named after the file (vue-bundle.js -> sh_export_vue_bundle).
#include "model.h"

#include <hermes/hermes.h>
#include <jsi/instrumentation.h>
#include <jsi/jsi.h>
#include <unistd.h>

#ifdef STATIC_HERMES
#include <hermes/VM/static_h.h>
#endif

#include <memory>
#include <string>
#include <vector>

namespace jsi = facebook::jsi;

namespace {

struct NativeHandle : jsi::NativeState {
	explicit NativeHandle(HObj *object) : object(object) {}
	~NativeHandle() override { h_free(object); }
	HObj *object;
};

std::vector<jsi::Object> protos_;
#ifdef STATIC_HERMES
SHRuntime *sh_runtime_ = nullptr;
#endif
std::string engine_name_ = "hermes";

jsi::Value wrap(jsi::Runtime &rt, HObj *object) {
	jsi::Object value = jsi::Object::create(rt, jsi::Value(rt, protos_[object->kind]));
	value.setNativeState(rt, std::make_shared<NativeHandle>(object));
	return value;
}

HObj *unwrap(jsi::Runtime &rt, const jsi::Value &value, int kind) {
	if (!value.isObject()) {
		return nullptr;
	}
	jsi::Object object = value.getObject(rt);
	if (!object.hasNativeState(rt)) {
		return nullptr;
	}
	HObj *native = std::static_pointer_cast<NativeHandle>(object.getNativeState(rt))->object;
	return native->kind == kind ? native : nullptr;
}

#ifdef STATIC_HERMES
} // namespace
extern "C" SHUnit *sh_export_prelude(void);
extern "C" SHUnit *sh_export_hello(void);
extern "C" SHUnit *sh_export_bench_main(void);
extern "C" SHUnit *sh_export_outline_bundle(void);
extern "C" SHUnit *sh_export_vue_bundle(void);
extern "C" SHUnit *sh_export_vue_native_bundle(void);
namespace {

void eval_file(jsi::Runtime &rt, const std::string &path) {
	std::string name = path.substr(path.find_last_of('/') + 1);
	name = name.substr(0, name.find('.'));
	for (char &c : name) {
		if (c == '-') {
			c = '_';
		}
	}
	SHUnitCreator creator = nullptr;
	if (name == "prelude") {
		creator = sh_export_prelude;
	} else if (name == "hello") {
		creator = sh_export_hello;
	} else if (name == "bench_main") {
		creator = sh_export_bench_main;
	} else if (name == "outline_bundle") {
		creator = sh_export_outline_bundle;
	} else if (name == "vue_bundle") {
		creator = sh_export_vue_bundle;
	} else if (name == "vue_native_bundle") {
		creator = sh_export_vue_native_bundle;
	}
	if (!creator) {
		throw jsi::JSError(rt, "no compiled unit for " + path);
	}
	SHLegacyValue result;
	if (!_sh_unit_init_guarded(sh_runtime_, creator, &result)) {
		throw jsi::JSError(rt, "unit " + name + " threw");
	}
}
#else
void eval_file(jsi::Runtime &rt, const std::string &path) {
	size_t length;
	char *source = h_read_file(path.c_str(), &length);
	// Source or precompiled Hermes bytecode (hermesc -emit-binary): the
	// runtime tells them apart.
	auto buffer = std::make_shared<jsi::StringBuffer>(std::string(source, length));
	free(source);
	rt.evaluateJavaScript(buffer, path);
}
#endif

jsi::Value dispatch(jsi::Runtime &rt, int id, const jsi::Value &self, const jsi::Value *argv, size_t argc) {
	HObj *object;
	auto number = [&](size_t index) { return index < argc ? argv[index].asNumber() : 0.0; };
	if (h_is_tree_function(id)) {
		double node = number(0), value = 0, extra = NAN;
		std::string text;
		bool has_text = false;
		if (argc > 1) {
			if (argv[1].isString()) {
				text = argv[1].getString(rt).utf8(rt);
				has_text = true;
			} else {
				value = argv[1].asNumber();
			}
		}
		if (argc > 2 && !argv[2].isUndefined()) {
			extra = argv[2].asNumber();
		}
		return h_tree_call(id, node, value, has_text ? text.data() : nullptr, text.size(), extra);
	}
	switch (id) {
		case F_now:
			return h_now_ms();
		case F_print:
			puts(argv[0].toString(rt).utf8(rt).c_str());
			return jsi::Value::undefined();
		case F_add:
			return number(0) + number(1);
		case F_strLen:
			return static_cast<double>(argv[0].getString(rt).utf8(rt).size());
		case F_strEcho:
			return jsi::String::createFromUtf8(rt, argv[0].getString(rt).utf8(rt));
		case F_makeNode: {
			HObj *node = h_new(K_NODE);
			node->v[0] = number(0);
			return wrap(rt, node);
		}
		case F_callN: {
			jsi::Function function = argv[0].getObject(rt).getFunction(rt);
			int count = static_cast<int>(number(1));
			double sum = 0;
			for (int index = 0; index < count; index++) {
				sum += function.call(rt, jsi::Value(index)).asNumber();
			}
			return sum;
		}
		case F_footprint:
			return h_footprint_bytes();
		case F_gc:
			rt.instrumentation().collectGarbage("bench");
			return jsi::Value::undefined();
		case F_live:
			return static_cast<double>(h_live_count);
		case F_heap: {
			auto info = rt.instrumentation().getHeapInfo(false);
			return static_cast<double>(info["hermes_allocatedBytes"]);
		}
		case F_evalFile:
			eval_file(rt, argv[0].getString(rt).utf8(rt));
			return jsi::Value::undefined();
		case F_nodeAddChild: {
			HObj *child;
			if (!(object = unwrap(rt, self, K_NODE)) || !(child = unwrap(rt, argv[0], K_NODE))) {
				break;
			}
			object->children += 1 + (child->children & 0);
			return object->children;
		}
		case F_nodeGetPose:
			if (!(object = unwrap(rt, self, K_NODE))) {
				break;
			}
			return wrap(rt, h_node_pose(object, static_cast<int>(number(0))));
		case F_nodeGetName:
			if (!(object = unwrap(rt, self, K_NODE))) {
				break;
			}
			return jsi::String::createFromAscii(rt, "bench", 5);
		case F_nodeGetX:
			if (!(object = unwrap(rt, self, K_NODE))) {
				break;
			}
			return object->v[0];
		case F_nodeSetX:
			if (!(object = unwrap(rt, self, K_NODE))) {
				break;
			}
			object->v[0] = number(0);
			return jsi::Value::undefined();
		case F_nodeTransform:
			if (!(object = unwrap(rt, self, K_NODE))) {
				break;
			}
			return wrap(rt, h_node_transform(object));
		case F_xformOrigin:
			if (!(object = unwrap(rt, self, K_XFORM))) {
				break;
			}
			return wrap(rt, h_xform_origin(object));
		case F_xformBasis:
			if (!(object = unwrap(rt, self, K_XFORM))) {
				break;
			}
			return wrap(rt, h_xform_basis(object));
		case F_basisX:
		case F_basisY:
		case F_basisZ:
			if (!(object = unwrap(rt, self, K_BASIS))) {
				break;
			}
			return wrap(rt, h_basis_axis(object, id - F_basisX));
		case F_vecX:
		case F_vecY:
		case F_vecZ:
			if (!(object = unwrap(rt, self, K_VEC3))) {
				break;
			}
			return object->v[id - F_vecX];
	}
	throw jsi::JSError(rt, "wrong native receiver");
}

} // namespace

int main(int argc, char **argv) {
	double t0 = h_now_ms();
	double footprint_base = h_footprint_bytes();
	if (argc < 3) {
		fprintf(stderr, "usage: host_hermes prelude.js main.js [args]\n");
		return 2;
	}
	const char *jit = getenv("HERMES_JIT");
	// HERMES_JIT=1: JIT after the default call threshold; 2: JIT every function.
	const bool use_jit = jit && (jit[0] == '1' || jit[0] == '2');
	const bool force_jit = jit && jit[0] == '2';
	auto config = ::hermes::vm::RuntimeConfig::Builder()
						  .withMicrotaskQueue(true)
						  .withEnableJIT(use_jit)
						  .withForceJIT(force_jit)
						  .withGCConfig(::hermes::vm::GCConfig::Builder()
										  .withMaxHeapSize(128u << 20)
										  .build())
						  .build();
#ifdef STATIC_HERMES
	engine_name_ = "static-hermes";
	sh_runtime_ = _sh_init(config);
	jsi::Runtime &rt = *_sh_get_hermes_runtime(sh_runtime_);
#else
	engine_name_ = force_jit ? "hermes-jit-force" : use_jit ? "hermes-jit" : "hermes";
	std::unique_ptr<facebook::hermes::HermesRuntime> runtime = facebook::hermes::makeHermesRuntime(config);
	jsi::Runtime &rt = *runtime;
#endif
	try {
		jsi::Object table(rt);
		for (int id = 0; id < F_COUNT; id++) {
			const char *name = h_function_names[id];
			table.setProperty(rt, name,
					jsi::Function::createFromHostFunction(rt, jsi::PropNameID::forAscii(rt, name), 0,
							[id](jsi::Runtime &rt, const jsi::Value &self, const jsi::Value *args, size_t count) {
								return dispatch(rt, id, self, args, count);
							}));
		}
		protos_.reserve(K_COUNT);
		protos_.emplace_back(rt);
		for (int kind = 1; kind < K_COUNT; kind++) {
			protos_.emplace_back(rt);
			table.setProperty(rt, h_proto_names[kind], jsi::Value(rt, protos_[kind]));
		}
		jsi::Array args(rt, static_cast<size_t>(argc - 3));
		for (int index = 3; index < argc; index++) {
			args.setValueAtIndex(rt, static_cast<size_t>(index - 3), jsi::String::createFromUtf8(rt, argv[index]));
		}
		table.setProperty(rt, "args", args);
		table.setProperty(rt, "engine", jsi::String::createFromUtf8(rt, engine_name_));
		table.setProperty(rt, "t0", t0);
		table.setProperty(rt, "footprintBase", footprint_base);
		rt.global().setProperty(rt, "__n", table);

		eval_file(rt, argv[1]);
		eval_file(rt, argv[2]);
		rt.drainMicrotasks();
	} catch (const jsi::JSError &error) {
		fprintf(stderr, "JS error: %s\n%s\n", error.getMessage().c_str(), error.getStack().c_str());
		return 1;
	} catch (const std::exception &error) {
		fprintf(stderr, "error: %s\n", error.what());
		return 1;
	}
	fflush(stdout);
	// Leave without tearing down the runtime.
	_exit(0);
}
