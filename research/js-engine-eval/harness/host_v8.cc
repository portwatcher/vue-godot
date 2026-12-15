// V8 host. Embeds the V8 that ships inside the official Node.js binary: this
// file is built as a Node addon only to reach V8's symbols and the process's
// V8 platform; it creates its own bare isolate and context (no Node globals)
// and runs the workloads there. V8 flags come from the node command line:
//   node [--jitless | --max-opt=N] run-v8.cjs prelude.js main.js args...
// Arguments arrive in HOST_ARGS (separated by \x1f).
#include "model.h"

#include <node.h>
#include <node_api.h>
#include <uv.h>
#include <v8.h>

#include <string>
#include <unistd.h>
#include <vector>

namespace {

constexpr v8::EmbedderDataTypeTag kTag = 1;

v8::Isolate *isolate_ = nullptr;
node::MultiIsolatePlatform *platform_ = nullptr;
v8::Global<v8::FunctionTemplate> templates_[K_COUNT];
v8::Global<v8::Context> context_;
std::string engine_name_ = "v8";
double footprint_base_ = 0;

struct Wrapper {
	HObj *object;
	v8::Global<v8::Object> handle;
};

void wrapper_weak(const v8::WeakCallbackInfo<Wrapper> &info) {
	Wrapper *wrapper = info.GetParameter();
	h_free(wrapper->object);
	wrapper->handle.Reset();
	delete wrapper;
}

v8::Local<v8::Value> wrap(v8::Isolate *isolate, HObj *object) {
	v8::Local<v8::Context> context = isolate->GetCurrentContext();
	v8::Local<v8::Object> value = templates_[object->kind]
			.Get(isolate)
			->InstanceTemplate()
			->NewInstance(context)
			.ToLocalChecked();
	value->SetAlignedPointerInInternalField(0, object, kTag);
	Wrapper *wrapper = new Wrapper{ object, v8::Global<v8::Object>(isolate, value) };
	wrapper->handle.SetWeak(wrapper, wrapper_weak, v8::WeakCallbackType::kParameter);
	return value;
}

HObj *unwrap(v8::Local<v8::Value> value, int kind) {
	if (!value->IsObject()) {
		return nullptr;
	}
	v8::Local<v8::Object> object = value.As<v8::Object>();
	if (object->InternalFieldCount() != 1) {
		return nullptr;
	}
	HObj *native = static_cast<HObj *>(object->GetAlignedPointerFromInternalField(0, kTag));
	return native && native->kind == kind ? native : nullptr;
}

// UTF-8 copy in a stack buffer when it fits (the runtime converts strings to
// UTF-8 before it builds a Godot String).
struct Utf8 {
	char stack[256];
	std::vector<char> heap;
	const char *data = nullptr;
	size_t length = 0;
	Utf8(v8::Isolate *isolate, v8::Local<v8::Value> value) {
		v8::Local<v8::String> string;
		if (!value->ToString(isolate->GetCurrentContext()).ToLocal(&string)) {
			data = "";
			return;
		}
		size_t needed = string->Utf8LengthV2(isolate) + 1;
		char *buffer = stack;
		if (needed > sizeof(stack)) {
			heap.resize(needed);
			buffer = heap.data();
		}
		length = string->WriteUtf8V2(isolate, buffer, needed, v8::String::WriteFlags::kNullTerminate) - 1;
		data = buffer;
	}
};

void throw_error(v8::Isolate *isolate, const char *message) {
	isolate->ThrowException(v8::Exception::TypeError(
			v8::String::NewFromUtf8(isolate, message).ToLocalChecked()));
}

void report(v8::Isolate *isolate, v8::TryCatch &try_catch, const char *where) {
	v8::String::Utf8Value text(isolate, try_catch.Exception());
	v8::Local<v8::Value> stack;
	std::string stack_text;
	if (try_catch.StackTrace(isolate->GetCurrentContext()).ToLocal(&stack)) {
		v8::String::Utf8Value value(isolate, stack);
		stack_text = *value ? *value : "";
	}
	fprintf(stderr, "%s: %s\n%s\n", where, *text ? *text : "?", stack_text.c_str());
	exit(1);
}

void eval_file(v8::Isolate *isolate, const char *path) {
	size_t length;
	char *source = h_read_file(path, &length);
	v8::Local<v8::Context> context = isolate->GetCurrentContext();
	v8::TryCatch try_catch(isolate);
	v8::Local<v8::String> code =
			v8::String::NewFromUtf8(isolate, source, v8::NewStringType::kNormal, static_cast<int>(length))
					.ToLocalChecked();
	free(source);
	v8::ScriptOrigin origin(v8::String::NewFromUtf8(isolate, path).ToLocalChecked());
	v8::Local<v8::Script> script;
	if (!v8::Script::Compile(context, code, &origin).ToLocal(&script)) {
		report(isolate, try_catch, path);
	}
	v8::Local<v8::Value> result;
	if (!script->Run(context).ToLocal(&result)) {
		report(isolate, try_catch, path);
	}
}

void dispatch(const v8::FunctionCallbackInfo<v8::Value> &info) {
	v8::Isolate *isolate = info.GetIsolate();
	v8::Local<v8::Context> context = isolate->GetCurrentContext();
	const int id = static_cast<int>(info.Data().As<v8::Int32>()->Value());
	const int argc = info.Length();
	auto number = [&](int index) {
		return info[index]->NumberValue(context).FromMaybe(0.0);
	};
	HObj *object;
	if (h_is_tree_function(id)) {
		double node = argc > 0 ? number(0) : 0, value = 0, extra = NAN;
		const char *text = nullptr;
		size_t text_length = 0;
		Utf8 *converted = nullptr;
		if (argc > 1) {
			if (info[1]->IsString()) {
				converted = new (alloca(sizeof(Utf8))) Utf8(isolate, info[1]);
				text = converted->data;
				text_length = converted->length;
			} else {
				value = number(1);
			}
		}
		if (argc > 2 && !info[2]->IsUndefined()) {
			extra = number(2);
		}
		double result = h_tree_call(id, node, value, text, text_length, extra);
		if (converted) {
			converted->~Utf8();
		}
		info.GetReturnValue().Set(result);
		return;
	}
	switch (id) {
		case F_now:
			info.GetReturnValue().Set(h_now_ms());
			return;
		case F_print: {
			Utf8 text(isolate, info[0]);
			puts(text.data);
			return;
		}
		case F_add:
			info.GetReturnValue().Set(number(0) + number(1));
			return;
		case F_strLen: {
			Utf8 text(isolate, info[0]);
			info.GetReturnValue().Set(static_cast<int32_t>(text.length));
			return;
		}
		case F_strEcho: {
			Utf8 text(isolate, info[0]);
			info.GetReturnValue().Set(
					v8::String::NewFromUtf8(isolate, text.data, v8::NewStringType::kNormal, static_cast<int>(text.length))
							.ToLocalChecked());
			return;
		}
		case F_makeNode: {
			HObj *node = h_new(K_NODE);
			node->v[0] = argc > 0 ? number(0) : 0;
			info.GetReturnValue().Set(wrap(isolate, node));
			return;
		}
		case F_callN: {
			v8::Local<v8::Function> function = info[0].As<v8::Function>();
			const int count = static_cast<int>(number(1));
			double sum = 0;
			v8::Local<v8::Value> receiver = v8::Undefined(isolate);
			for (int index = 0; index < count; index++) {
				v8::Local<v8::Value> argument = v8::Integer::New(isolate, index);
				v8::Local<v8::Value> result;
				if (!function->Call(context, receiver, 1, &argument).ToLocal(&result)) {
					return;
				}
				sum += result->NumberValue(context).FromMaybe(0.0);
			}
			info.GetReturnValue().Set(sum);
			return;
		}
		case F_footprint:
			info.GetReturnValue().Set(h_footprint_bytes());
			return;
		case F_gc:
			isolate->LowMemoryNotification();
			return;
		case F_live:
			info.GetReturnValue().Set(static_cast<double>(h_live_count));
			return;
		case F_heap: {
			v8::HeapStatistics statistics;
			isolate->GetHeapStatistics(&statistics);
			info.GetReturnValue().Set(static_cast<double>(statistics.used_heap_size()));
			return;
		}
		case F_evalFile: {
			Utf8 path(isolate, info[0]);
			eval_file(isolate, path.data);
			return;
		}
		case F_nodeAddChild: {
			HObj *child;
			if (!(object = unwrap(info.This(), K_NODE)) || !(child = unwrap(info[0], K_NODE))) {
				break;
			}
			object->children += 1 + (child->children & 0);
			info.GetReturnValue().Set(object->children);
			return;
		}
		case F_nodeGetPose:
			if (!(object = unwrap(info.This(), K_NODE))) {
				break;
			}
			info.GetReturnValue().Set(wrap(isolate, h_node_pose(object, static_cast<int>(number(0)))));
			return;
		case F_nodeGetName:
			if (!(object = unwrap(info.This(), K_NODE))) {
				break;
			}
			info.GetReturnValue().Set(v8::String::NewFromUtf8Literal(isolate, "bench"));
			return;
		case F_nodeGetX:
			if (!(object = unwrap(info.This(), K_NODE))) {
				break;
			}
			info.GetReturnValue().Set(object->v[0]);
			return;
		case F_nodeSetX:
			if (!(object = unwrap(info.This(), K_NODE))) {
				break;
			}
			object->v[0] = number(0);
			return;
		case F_nodeTransform:
			if (!(object = unwrap(info.This(), K_NODE))) {
				break;
			}
			info.GetReturnValue().Set(wrap(isolate, h_node_transform(object)));
			return;
		case F_xformOrigin:
			if (!(object = unwrap(info.This(), K_XFORM))) {
				break;
			}
			info.GetReturnValue().Set(wrap(isolate, h_xform_origin(object)));
			return;
		case F_xformBasis:
			if (!(object = unwrap(info.This(), K_XFORM))) {
				break;
			}
			info.GetReturnValue().Set(wrap(isolate, h_xform_basis(object)));
			return;
		case F_basisX:
		case F_basisY:
		case F_basisZ:
			if (!(object = unwrap(info.This(), K_BASIS))) {
				break;
			}
			info.GetReturnValue().Set(wrap(isolate, h_basis_axis(object, id - F_basisX)));
			return;
		case F_vecX:
		case F_vecY:
		case F_vecZ:
			if (!(object = unwrap(info.This(), K_VEC3))) {
				break;
			}
			info.GetReturnValue().Set(object->v[id - F_vecX]);
			return;
	}
	throw_error(isolate, "wrong native receiver");
}

void set(v8::Isolate *isolate, v8::Local<v8::Object> target, const char *name, v8::Local<v8::Value> value) {
	target->Set(isolate->GetCurrentContext(), v8::String::NewFromUtf8(isolate, name).ToLocalChecked(), value).Check();
}

void run(const std::vector<std::string> &args, double t0) {
	// The process's V8 platform (Node's), and an own uv loop for the
	// isolate's registration: this isolate never runs Node code.
	v8::Isolate *outer = v8::Isolate::GetCurrent();
	node::Environment *environment = node::GetCurrentEnvironment(outer->GetCurrentContext());
	platform_ = node::GetMultiIsolatePlatform(environment);
	static uv_loop_t loop;
	uv_loop_init(&loop);
	std::shared_ptr<node::ArrayBufferAllocator> allocator = node::ArrayBufferAllocator::Create();
	isolate_ = node::NewIsolate(allocator, &loop, platform_);
	{
		v8::Locker locker(isolate_);
		v8::Isolate::Scope isolate_scope(isolate_);
		v8::HandleScope handle_scope(isolate_);
		isolate_->SetMicrotasksPolicy(v8::MicrotasksPolicy::kExplicit);
		v8::Local<v8::Context> context = v8::Context::New(isolate_);
		context_.Reset(isolate_, context);
		v8::Context::Scope context_scope(context);

		v8::Local<v8::Object> table = v8::Object::New(isolate_);
		for (int id = 0; id < F_COUNT; id++) {
			v8::Local<v8::FunctionTemplate> function_template = v8::FunctionTemplate::New(
					isolate_, dispatch, v8::Int32::New(isolate_, id), v8::Local<v8::Signature>(), 0,
					v8::ConstructorBehavior::kThrow);
			set(isolate_, table, h_function_names[id], function_template->GetFunction(context).ToLocalChecked());
		}
		for (int kind = 1; kind < K_COUNT; kind++) {
			v8::Local<v8::FunctionTemplate> class_template = v8::FunctionTemplate::New(isolate_);
			class_template->InstanceTemplate()->SetInternalFieldCount(1);
			templates_[kind].Reset(isolate_, class_template);
			v8::Local<v8::Function> constructor = class_template->GetFunction(context).ToLocalChecked();
			set(isolate_, table, h_proto_names[kind],
					constructor->Get(context, v8::String::NewFromUtf8Literal(isolate_, "prototype")).ToLocalChecked());
		}
		v8::Local<v8::Array> arguments = v8::Array::New(isolate_);
		for (size_t index = 2; index < args.size(); index++) {
			arguments->Set(context, static_cast<uint32_t>(index - 2),
					v8::String::NewFromUtf8(isolate_, args[index].c_str()).ToLocalChecked()).Check();
		}
		set(isolate_, table, "args", arguments);
		set(isolate_, table, "engine", v8::String::NewFromUtf8(isolate_, engine_name_.c_str()).ToLocalChecked());
		set(isolate_, table, "t0", v8::Number::New(isolate_, t0));
		set(isolate_, table, "footprintBase", v8::Number::New(isolate_, footprint_base_));
		set(isolate_, context->Global(), "__n", table);

		eval_file(isolate_, args[0].c_str());
		eval_file(isolate_, args[1].c_str());
		isolate_->PerformMicrotaskCheckpoint();
		platform_->DrainTasks(isolate_);
		isolate_->PerformMicrotaskCheckpoint();
		fflush(stdout);
	}
	// The process exits right after; the isolate is not torn down.
}

std::vector<std::string> split_arguments(const char *joined) {
	std::vector<std::string> out;
	std::string current;
	for (const char *cursor = joined; *cursor; cursor++) {
		if (*cursor == '\x1f') {
			out.push_back(current);
			current.clear();
		} else {
			current.push_back(*cursor);
		}
	}
	out.push_back(current);
	return out;
}

} // namespace

extern "C" NAPI_MODULE_EXPORT napi_value napi_register_module_v1(napi_env, napi_value exports) {
	const double t0 = h_now_ms();
	footprint_base_ = h_footprint_bytes();
	const char *joined = getenv("HOST_ARGS");
	const char *engine = getenv("HOST_ENGINE");
	if (engine) {
		engine_name_ = engine;
	}
	if (!joined) {
		fprintf(stderr, "HOST_ARGS is not set\n");
		exit(2);
	}
	run(split_arguments(joined), t0);
	// The extra isolate is not torn down; leave before Node's V8 teardown.
	fflush(stdout);
	_exit(0);
	return exports;
}
