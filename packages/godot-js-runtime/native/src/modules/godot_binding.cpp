#include "godot_js_runtime/modules/godot_binding.hpp"

#include <algorithm>
#include <atomic>
#include <cmath>
#include <cstddef>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <deque>
#include <limits>
#include <memory>
#include <mutex>
#include <new>
#include <optional>
#include <string>
#include <thread>
#include <type_traits>
#include <unordered_map>
#include <unordered_set>
#include <utility>
#include <vector>

#include <godot_cpp/classes/object.hpp>
#include <godot_cpp/core/class_db.hpp>
#include <godot_cpp/core/memory.hpp>
#include <godot_cpp/core/object_id.hpp>
#include <godot_cpp/godot.hpp>
#include <godot_cpp/variant/array.hpp>
#include <godot_cpp/variant/callable.hpp>
#include <godot_cpp/variant/callable_custom.hpp>
#include <godot_cpp/variant/dictionary.hpp>
#include <godot_cpp/variant/node_path.hpp>
#include <godot_cpp/variant/packed_byte_array.hpp>
#include <godot_cpp/variant/packed_color_array.hpp>
#include <godot_cpp/variant/packed_float32_array.hpp>
#include <godot_cpp/variant/packed_float64_array.hpp>
#include <godot_cpp/variant/packed_int32_array.hpp>
#include <godot_cpp/variant/packed_int64_array.hpp>
#include <godot_cpp/variant/packed_string_array.hpp>
#include <godot_cpp/variant/packed_vector2_array.hpp>
#include <godot_cpp/variant/packed_vector3_array.hpp>
#include <godot_cpp/variant/packed_vector4_array.hpp>
#include <godot_cpp/variant/rid.hpp>
#include <godot_cpp/variant/signal.hpp>
#include <godot_cpp/variant/string.hpp>
#include <godot_cpp/variant/string_name.hpp>
#include <godot_cpp/variant/utility_functions.hpp>
#include <godot_cpp/variant/variant.hpp>

#include "godot_js_runtime/generated/binding_metadata.gen.hpp"
#include "godot_js_runtime/generated/utility_dispatch.gen.hpp"
#include "godot_js_runtime/modules/class_reflection.hpp"
#include "godot_js_runtime/runtime/call_boundary.hpp"
#include "godot_js_runtime/runtime/execution_budget.hpp"
#include "godot_js_runtime/runtime/native_dispatch.hpp"
#include "godot_js_runtime/runtime/scoped_js_value.hpp"
#include "godot_js_runtime/runtime/string_conversion.hpp"
#include "quickjs.h"

namespace godot_js_runtime {

namespace {

constexpr std::uint32_t METHOD_STATIC = 1U;
constexpr std::uint32_t METHOD_VARARG = 2U;
constexpr std::uint32_t METHOD_VIRTUAL = 4U;
constexpr std::uint32_t NO_INDEX = std::numeric_limits<std::uint32_t>::max();
constexpr std::int64_t MAX_SAFE_JAVASCRIPT_INTEGER = 9007199254740991LL;
constexpr std::size_t MAX_CONVERSION_DEPTH = 64U;

std::atomic_size_t live_wrappers = 0;
std::atomic_size_t live_callback_roots = 0;
std::atomic_uint64_t next_callback_serial = 1;

JSValue javascript_string(JSContext *context, const godot::String &value) {
	const godot::CharString utf8 = value.utf8();
	return JS_NewStringLen(
			context,
			utf8.get_data(),
			static_cast<std::size_t>(utf8.length()));
}

JSValue javascript_integer(JSContext *context, std::int64_t value) {
	if (value >= -MAX_SAFE_JAVASCRIPT_INTEGER && value <= MAX_SAFE_JAVASCRIPT_INTEGER) {
		return JS_NewInt64(context, value);
	}
	return JS_NewBigInt64(context, value);
}

bool starts_with(const std::string &value, const char *prefix) {
	const std::size_t prefix_length = std::strlen(prefix);
	return value.size() >= prefix_length &&
			value.compare(0, prefix_length, prefix) == 0;
}

bool is_packed_variant_type(godot::Variant::Type type) {
	return type >= godot::Variant::PACKED_BYTE_ARRAY &&
			type <= godot::Variant::PACKED_VECTOR4_ARRAY;
}

// A new typed array over a copy of `byte_count` bytes. The typed array
// constructor reads offset and length arguments (argv[1], argv[2]) whether
// or not they are passed, so all three are given.
JSValue typed_array_from_bytes(
		JSContext *context,
		const std::uint8_t *bytes,
		std::size_t byte_count,
		std::size_t element_count,
		JSTypedArrayEnum typed_array_type) {
	JSValue buffer = JS_NewArrayBufferCopy(context, byte_count == 0U ? nullptr : bytes, byte_count);
	if (JS_IsException(buffer)) {
		return JS_EXCEPTION;
	}
	JSValueConst arguments[] = {
		buffer,
		JS_NewInt32(context, 0),
		JS_NewInt64(context, static_cast<std::int64_t>(element_count)),
	};
	JSValue result = JS_NewTypedArray(context, 3, arguments, typed_array_type);
	JS_FreeValue(context, buffer);
	return result;
}

// The converted arguments of one native call, with the array of Variant
// pointers that Godot takes: on the stack for the usual handful, on the
// heap beyond that (no allocation per call in the common case).
class ArgumentBuffer {
public:
	static constexpr std::size_t INLINE_CAPACITY = 8U;

	ArgumentBuffer() = default;
	ArgumentBuffer(const ArgumentBuffer &) = delete;
	ArgumentBuffer &operator=(const ArgumentBuffer &) = delete;

	~ArgumentBuffer() {
		for (std::size_t index = 0; index < inline_count; ++index) {
			inline_values()[index].~Variant();
		}
	}

	void reserve(std::size_t capacity) {
		if (capacity > INLINE_CAPACITY && !on_heap) {
			move_to_heap(capacity);
		}
	}

	// Constructs the next value in place from `source` (anything a Variant
	// is constructed from).
	template <typename Source>
	void emplace(Source &&source) {
		if (!on_heap && inline_count == INLINE_CAPACITY) {
			move_to_heap(INLINE_CAPACITY * 2U);
		}
		if (on_heap) {
			if (heap_values.size() == heap_values.capacity()) {
				move_to_heap(heap_values.capacity() * 2U);
			}
			heap_values.emplace_back(std::forward<Source>(source));
			heap_pointers.push_back(&heap_values.back());
			return;
		}
		godot::Variant *slot = new (inline_values() + inline_count)
				godot::Variant(std::forward<Source>(source));
		inline_pointers[inline_count] = slot;
		++inline_count;
	}

	void push(godot::Variant &&value) {
		if (!on_heap && inline_count == INLINE_CAPACITY) {
			move_to_heap(INLINE_CAPACITY * 2U);
		}
		if (on_heap) {
			if (heap_values.size() == heap_values.capacity()) {
				move_to_heap(heap_values.capacity() * 2U);
			}
			heap_values.push_back(std::move(value));
			heap_pointers.push_back(&heap_values.back());
			return;
		}
		godot::Variant *slot =
				new (inline_values() + inline_count) godot::Variant(std::move(value));
		inline_pointers[inline_count] = slot;
		++inline_count;
	}

	std::size_t size() const {
		return on_heap ? heap_values.size() : inline_count;
	}

	bool empty() const {
		return size() == 0U;
	}

	godot::Variant &operator[](std::size_t index) {
		return on_heap ? heap_values[index] : inline_values()[index];
	}

	const godot::Variant *const *pointers() const {
		return on_heap ? heap_pointers.data() : inline_pointers;
	}

	const godot::Variant **mutable_pointers() {
		return on_heap ? heap_pointers.data() : inline_pointers;
	}

	// The values themselves, contiguous.
	const godot::Variant *data() {
		return on_heap ? heap_values.data() : inline_values();
	}

private:
	godot::Variant *inline_values() {
		return reinterpret_cast<godot::Variant *>(inline_storage);
	}

	// Moves every value to the heap vector, which then has room for
	// `capacity` values without moving again (the pointers stay valid).
	void move_to_heap(std::size_t capacity) {
		std::vector<godot::Variant> values;
		values.reserve(capacity);
		if (on_heap) {
			for (godot::Variant &value : heap_values) {
				values.push_back(std::move(value));
			}
		} else {
			for (std::size_t index = 0; index < inline_count; ++index) {
				values.push_back(std::move(inline_values()[index]));
				inline_values()[index].~Variant();
			}
			inline_count = 0;
		}
		heap_values = std::move(values);
		heap_pointers.clear();
		heap_pointers.reserve(capacity);
		for (godot::Variant &value : heap_values) {
			heap_pointers.push_back(&value);
		}
		on_heap = true;
	}

	alignas(godot::Variant) std::byte inline_storage[INLINE_CAPACITY * sizeof(godot::Variant)];
	const godot::Variant *inline_pointers[INLINE_CAPACITY] = {};
	std::size_t inline_count = 0;
	bool on_heap = false;
	std::vector<godot::Variant> heap_values;
	std::vector<const godot::Variant *> heap_pointers;
};

} // namespace

struct GodotBinding::Impl {
	struct WrapperPayload;
	struct CallbackRoot;

	// How a value of a declared type ("int", "enum::Node.ProcessMode",
	// "Node3D", "Vector2", ...) is converted, parsed once from the type
	// spelling. SLOW: always through to_variant.
	enum class ArgumentKind : std::uint8_t {
		UNPARSED,
		SLOW,
		VARIANT,
		BOOL,
		INT,
		FLOAT,
		STRING,
		STRING_NAME,
		NODE_PATH,
		OBJECT,
		BUILTIN,
	};

	struct ArgumentType {
		ArgumentKind kind = ArgumentKind::UNPARSED;
		// BUILTIN (and STRING, STRING_NAME, NODE_PATH): the Variant type.
		godot::Variant::Type variant_type = godot::Variant::NIL;
		// OBJECT: the expected class, NO_INDEX for any object.
		std::uint32_t class_index = NO_INDEX;
	};

	// How a method's return value comes back from a ptrcall (NONE: the
	// method is called through Variants).
	enum class ReturnKind : std::uint8_t {
		NONE,
		VOID,
		BOOL,
		INT,
		FLOAT,
		STRING,
		OBJECT,
		VARIANT,
		BUILTIN,
	};

	struct ReturnType {
		ReturnKind kind = ReturnKind::NONE;
		godot::Variant::Type variant_type = godot::Variant::NIL;
	};


	struct WeakObjectEntry {
		JSValue weak_reference = JS_UNDEFINED;
		std::uint64_t serial = 0;
	};

	struct DeferredObjectEntry {
		std::uint64_t object_id = 0;
		std::uint64_t serial = 0;
	};

	struct WeakContainerEntry {
		JSValue weak_reference = JS_UNDEFINED;
		std::uint64_t serial = 0;
	};

	struct SignalConnection {
		godot::Signal signal;
		godot::Callable callable;
		std::uint64_t owner_id = 0;
	};

	struct WrapperPayload {
		Impl *binding = nullptr;
		godot::Variant value;
		std::uint32_t builtin_index = NO_INDEX;
		std::uint32_t class_index = NO_INDEX;
		std::uint64_t object_id = 0;
		std::uint64_t serial = 0;

		bool is_object() const {
			return object_id != 0;
		}
	};

	// One entry per class with a JavaScript prototype. Indexes below
	// generated::CLASSES_COUNT are the generated classes in table order;
	// higher indexes are classes reflected from ClassDB at run time
	// (classes of other GDExtensions and engine classes newer than the
	// generated tables).
	// A method bind resolved once and reused. Only for methods of engine
	// classes: their binds live as long as the process, while a hot reload
	// of another GDExtension in the editor replaces the binds of its classes
	// (those are looked up per call).
	struct MethodBindCache {
		GDExtensionMethodBindPtr method_bind = nullptr;
		bool resolved = false;
	};

	enum class PtrcallSupport : std::uint8_t {
		UNKNOWN,
		NO,
		YES,
	};

	// What a generated method needs per call, built on its first call.
	struct GeneratedMethodState {
		godot::StringName method_name;
		MethodBindCache bind_cache;
		// Whether calls with every declared argument may use ptrcall (see
		// ptrcall_support), and how its result is read.
		PtrcallSupport ptrcall = PtrcallSupport::UNKNOWN;
		ReturnType return_type;
	};

	// A generated utility function called through its pointer when its
	// signature has only plain types (see utility_state).
	struct UtilityState {
		bool resolved = false;
		GDExtensionPtrUtilityFunction function = nullptr;
		ReturnType return_type;
	};

	// What a generated property needs per access, built on its first use.
	struct GeneratedPropertyState {
		godot::StringName name;
		// The type that assigned values are converted to (an editor hint
		// such as "BaseMaterial3D,ShaderMaterial" resolved to its class).
		std::string value_type;
		ArgumentType value_kind;
	};

	struct ClassRecord {
		std::string name;
		godot::StringName godot_name;
		bool godot_name_ready = false;
		std::uint32_t parent = NO_INDEX;
		bool generated = false;
		bool instantiable = false;
		bool refcounted = false;
		// Names of the integer constants, enums and static methods on the
		// constructor; singletons of the class receive the same values.
		std::vector<std::string> static_value_names;
	};

	struct DynamicMethod {
		std::uint32_t owner = NO_INDEX;
		std::string name;
		godot::StringName godot_name;
		std::vector<ReflectedArgument> arguments;
		std::uint16_t required_arguments_count = 0;
		std::uint32_t flags = 0;
		bool has_hash = false;
		std::uint32_t hash = 0;
		// Used only when the owner is an engine class (see MethodBindCache).
		MethodBindCache bind_cache;
		mutable std::vector<ArgumentType> argument_types;
	};

	struct DynamicProperty {
		std::uint32_t owner = NO_INDEX;
		std::string name;
		godot::StringName godot_name;
		std::string type;
	};

	struct DynamicSignal {
		std::uint32_t owner = NO_INDEX;
		std::string name;
	};

	// State of a singleton's one-shot lazy prototype (see
	// named_singleton_object).
	struct LazyPrototypeState {
		std::uint32_t class_index = NO_INDEX;
		std::uint64_t object_id = 0;
		bool resolved = false;
	};

	// The part of a method description that argument checks and
	// conversion need, for generated and reflected methods alike.
	struct MethodView {
		const char *owner_name = "";
		const char *name = "";
		std::uint32_t flags = 0;
		std::uint16_t arguments_count = 0;
		std::uint16_t required_arguments_count = 0;
		const generated::BindingArgument *generated_arguments = nullptr;
		const ReflectedArgument *reflected_arguments = nullptr;
		// Parsed argument types, filled on first use (same length as the
		// declared arguments).
		ArgumentType *argument_types = nullptr;

		const char *argument_name(int index) const {
			return generated_arguments != nullptr
					? generated_arguments[index].name
					: reflected_arguments[index].name.c_str();
		}

		const char *argument_type(int index) const {
			return generated_arguments != nullptr
					? generated_arguments[index].type
					: reflected_arguments[index].type.c_str();
		}
	};

	class JavaScriptCallable final : public godot::CallableCustom {
	public:
		explicit JavaScriptCallable(std::shared_ptr<CallbackRoot> root) : root(std::move(root)) {
		}

		~JavaScriptCallable() override;

		std::uint32_t hash() const override;
		godot::String get_as_text() const override;
		CompareEqualFunc get_compare_equal_func() const override;
		CompareLessFunc get_compare_less_func() const override;
		bool is_valid() const override;
		godot::ObjectID get_object() const override;
		int get_argument_count(bool &valid) const override;
		void call(
				const godot::Variant **arguments,
				int argument_count,
				godot::Variant &return_value,
				GDExtensionCallError &call_error) const override;

	private:
		static bool equal(
				const godot::CallableCustom *left,
				const godot::CallableCustom *right);
		static bool less(
				const godot::CallableCustom *left,
				const godot::CallableCustom *right);

		friend struct Impl;
		std::shared_ptr<CallbackRoot> root;
	};

	// Callables whose last copy went away on another thread. Only the owner
	// thread may free their JavaScript values. Each root shares this list, so a
	// Callable can outlive the binding.
	struct ReleasedElsewhere {
		std::mutex mutex;
		std::vector<std::shared_ptr<CallbackRoot>> roots;
		std::atomic_bool any = false;
		bool closed = false;

		void add(std::shared_ptr<CallbackRoot> root) {
			std::lock_guard<std::mutex> lock(mutex);
			if (!closed) {
				roots.push_back(std::move(root));
				any.store(true, std::memory_order_release);
			}
		}

		std::vector<std::shared_ptr<CallbackRoot>> take() {
			std::vector<std::shared_ptr<CallbackRoot>> taken;
			if (any.load(std::memory_order_acquire)) {
				std::lock_guard<std::mutex> lock(mutex);
				taken.swap(roots);
				any.store(false, std::memory_order_release);
			}
			return taken;
		}

		// The roots refer to this list: without this they keep each other.
		void close() {
			std::lock_guard<std::mutex> lock(mutex);
			closed = true;
			roots.clear();
		}
	};

	struct CallbackRoot {
		Impl *binding = nullptr;
		std::shared_ptr<ReleasedElsewhere> released_elsewhere;
		std::thread::id owner_thread;
		JSValue target = JS_UNDEFINED;
		JSValue function = JS_UNDEFINED;
		std::uint64_t serial = 0;
		std::uint64_t target_object_id = 0;
		int argument_count = 0;
		bool active = true;
		// Which signals it is connected to. Timers call between two pieces
		// of the engine's work, so the jobs of one run before the next.
		bool on_timer = false;
		bool on_other_signal = false;
		// Calls that wait for the end of a script, and whether the Callable
		// went away before them.
		int waiting_calls = 0;
		bool callable_gone = false;

		bool is_usable() const {
			return active && binding != nullptr && binding->context != nullptr &&
					(target_object_id == 0 ||
							godot::gdextension_interface::object_get_instance_from_id(
									target_object_id) != nullptr);
		}

		CallMoment call_moment() const {
			return on_timer && !on_other_signal ? CallMoment::SETTLED
												: CallMoment::ENGINE_WORK;
		}

		void release(JSContext *release_context) {
			if (!active) {
				return;
			}
			active = false;
			if (release_context != nullptr) {
				JS_FreeValue(release_context, target);
				JS_FreeValue(release_context, function);
			}
			target = JS_UNDEFINED;
			function = JS_UNDEFINED;
			binding = nullptr;
			live_callback_roots.fetch_sub(1, std::memory_order_acq_rel);
		}
	};

	static void call_root(
			const std::shared_ptr<CallbackRoot> &root,
			const godot::Variant **arguments,
			int argument_count,
			godot::Variant &return_value,
			GDExtensionCallError &call_error);

	ConsoleSink &console_sink;
	JSContext *context = nullptr;
	JSRuntime *runtime = nullptr;
	JSClassID object_class_id = 0;
	JSClassID constructor_class_id = 0;
	JSClassID lazy_prototype_class_id = 0;
	std::vector<JSClassID> builtin_class_ids;
	std::unordered_map<JSClassID, std::uint32_t> builtin_index_by_class_id;
	std::vector<JSValue> class_prototypes;
	std::vector<JSValue> class_constructors;
	std::vector<JSValue> builtin_prototypes;
	std::vector<JSValue> builtin_constructors;
	std::unordered_map<std::string, std::uint32_t> class_index_by_name;
	std::deque<ClassRecord> class_records;
	// Hot-path flag per class index: 1 when the members of the class are on
	// its prototype and constructor.
	std::vector<std::uint8_t> class_members_ready;
	std::unordered_map<const void *, std::uint32_t> class_index_by_prototype;
	std::deque<DynamicMethod> dynamic_methods;
	std::deque<DynamicProperty> dynamic_properties;
	std::deque<DynamicSignal> dynamic_signals;
	// Those that had their first lookup in this frame.
	std::vector<LazyPrototypeState> used_lazy_prototypes;
	// Per generated method, property and builtin member, filled on first
	// use (indexes as in the generated tables).
	std::vector<std::unique_ptr<GeneratedMethodState>> generated_method_states;
	std::vector<std::unique_ptr<GeneratedPropertyState>> generated_property_states;
	std::vector<std::unique_ptr<godot::StringName>> builtin_member_names;
	std::vector<ArgumentType> generated_argument_types;
	std::vector<UtilityState> utility_states;
	struct StringConversionEntry {
		JSValue string = JS_UNDEFINED;
		ArgumentKind kind = ArgumentKind::UNPARSED;
		godot::Variant value;
	};
	static constexpr std::size_t STRING_CONVERSION_SLOTS = 256U;
	// Longer strings are converted every time: the cache would keep them
	// alive twice (JavaScript and Godot copies) until their slot is reused.
	// Names and paths, which the cache is for, are far shorter.
	static constexpr std::int64_t STRING_CONVERSION_MAX_LENGTH = 256;
	std::vector<StringConversionEntry> string_conversions;
	// Class tags of the generated classes, looked up once (an engine
	// class's tag is fixed for the process); nullptr until looked up.
	std::vector<void *> generated_class_tags;
	std::vector<std::uint8_t> generated_class_tag_resolved;
	// Pointer to the internal value of a Variant, per Variant type;
	// empty when the engine does not offer it.
	std::vector<GDExtensionVariantGetInternalPtrFunc> variant_internal_getters;
	GDExtensionObjectPtr class_db_singleton = nullptr;
	// The host's accounting of time in native calls (not counted by the
	// execution limit); null when the host gives none.
	ExecutionBudget *execution_budget = nullptr;
	JavaScriptCallBoundary *call_boundary = nullptr;
	godot::StringName class_call_static_name;
	godot::StringName timeout_signal_name{ "timeout" };
	std::vector<std::string> export_names;
	// Value types of generated properties whose dump type is an editor hint
	// ("BaseMaterial3D,ShaderMaterial" -> "Material"), by that hint.
	std::unordered_map<std::string, std::string> property_value_types;
	JSValue function_prototype = JS_UNDEFINED;
	GDExtensionMethodBindPtr object_get_class = nullptr;
	GDExtensionMethodBindPtr object_is_class_method = nullptr;
	// True when the running engine is newer than the generated tables, so
	// generated classes may lack members that ClassDB has.
	bool supplement_generated_classes = false;
	std::unordered_map<std::string, std::uint32_t> builtin_index_by_name;
	std::vector<std::int32_t> builtin_index_by_variant_type;
	std::unordered_map<std::uint64_t, WeakObjectEntry> object_wrappers;
	std::vector<WeakContainerEntry> container_wrappers;
	std::vector<DeferredObjectEntry> deferred_object_entries;
	std::vector<std::weak_ptr<CallbackRoot>> callback_roots;
	std::vector<std::shared_ptr<CallbackRoot>> deferred_callback_releases;
	std::shared_ptr<ReleasedElsewhere> released_elsewhere =
			std::make_shared<ReleasedElsewhere>();
	std::size_t container_wrappers_prune_size = 64U;
	std::size_t callback_roots_prune_size = 64U;
	std::vector<SignalConnection> signal_connections;
	std::size_t signal_connections_prune_size = 64U;
	JSValue weak_reference_constructor = JS_UNDEFINED;
	JSValue module_object = JS_UNDEFINED;
	std::uint64_t next_wrapper_serial = 1;
	bool installed = false;
	bool shutting_down = false;
	bool in_wrapper_finalizer = false;
	std::optional<bool> editor_hint_cache;
	std::thread::id owner_thread;
	GDExtensionObjectPtr pending_script_owner = nullptr;
	bool pending_script_owner_consumed = false;

	explicit Impl(ConsoleSink &console_sink) : console_sink(console_sink) {
		builtin_index_by_variant_type.assign(
				static_cast<std::size_t>(godot::Variant::VARIANT_MAX),
				-1);
		for (std::uint32_t index = 0; index < generated::CLASSES_COUNT; ++index) {
			class_index_by_name.emplace(generated::CLASSES[index].name, index);
		}
		for (std::uint32_t index = 0; index < generated::CLASSES_COUNT; ++index) {
			const generated::BindingClass &binding_class = generated::CLASSES[index];
			ClassRecord record;
			record.name = binding_class.name;
			record.generated = true;
			record.instantiable = binding_class.is_instantiable;
			record.refcounted = binding_class.is_refcounted;
			if (binding_class.inherits != nullptr && binding_class.inherits[0] != '\0') {
				const auto parent = class_index_by_name.find(binding_class.inherits);
				if (parent != class_index_by_name.end()) {
					record.parent = parent->second;
				}
			}
			for (std::uint32_t offset = 0; offset < binding_class.constants_count; ++offset) {
				record.static_value_names.emplace_back(
						generated::CONSTANTS[binding_class.constants_offset + offset].name);
			}
			for (std::uint32_t offset = 0; offset < binding_class.enums_count; ++offset) {
				std::string enum_name(
						generated::ENUMS[binding_class.enums_offset + offset].name);
				const std::size_t separator = enum_name.rfind('.');
				if (separator != std::string::npos) {
					enum_name = enum_name.substr(separator + 1);
				}
				record.static_value_names.push_back(std::move(enum_name));
			}
			for (std::uint32_t offset = 0; offset < binding_class.methods_count; ++offset) {
				const generated::BindingMethod &method =
						generated::METHODS[binding_class.methods_offset + offset];
				if ((method.flags & METHOD_STATIC) != 0) {
					record.static_value_names.emplace_back(method.name);
				}
			}
			class_records.push_back(std::move(record));
		}
		for (std::uint32_t index = 0; index < generated::BUILTINS_COUNT; ++index) {
			const generated::BindingBuiltin &builtin = generated::BUILTINS[index];
			builtin_index_by_name.emplace(builtin.name, index);
			if (builtin.variant_type < builtin_index_by_variant_type.size()) {
				builtin_index_by_variant_type[builtin.variant_type] =
						static_cast<std::int32_t>(index);
			}
		}
	}

	static std::mutex context_bindings_mutex;
	static std::unordered_map<JSContext *, Impl *> context_bindings;
	// Bumped on every registration change, so a thread's cached lookup
	// below is valid only while no context was added or removed since.
	static std::atomic_uint64_t context_bindings_generation;

	struct ContextBindingCache {
		JSContext *context = nullptr;
		Impl *binding = nullptr;
		std::uint64_t generation = 0;
	};

	// Every native callback starts here, so the common case (the same
	// context as the previous call on this thread) takes no lock.
	static Impl *from_context(JSContext *lookup_context) {
		thread_local ContextBindingCache cache;
		if (cache.context == lookup_context &&
				cache.generation == context_bindings_generation.load(std::memory_order_acquire)) {
			return cache.binding;
		}
		std::lock_guard<std::mutex> lock(context_bindings_mutex);
		const auto iterator = context_bindings.find(lookup_context);
		Impl *binding = iterator == context_bindings.end() ? nullptr : iterator->second;
		cache.context = lookup_context;
		cache.binding = binding;
		cache.generation = context_bindings_generation.load(std::memory_order_acquire);
		return binding;
	}

	static void register_context(JSContext *binding_context, Impl *binding) {
		std::lock_guard<std::mutex> lock(context_bindings_mutex);
		context_bindings.emplace(binding_context, binding);
		context_bindings_generation.fetch_add(1, std::memory_order_acq_rel);
	}

	static void unregister_context(JSContext *binding_context) {
		std::lock_guard<std::mutex> lock(context_bindings_mutex);
		context_bindings.erase(binding_context);
		context_bindings_generation.fetch_add(1, std::memory_order_acq_rel);
	}

	static void object_finalizer(JSRuntime *, JSValueConst value) {
		JSClassID class_id = 0;
		WrapperPayload *payload = static_cast<WrapperPayload *>(
				JS_GetAnyOpaque(value, &class_id));
		if (payload == nullptr) {
			return;
		}
		Impl *binding = payload->binding;
		if (binding != nullptr) {
			binding->in_wrapper_finalizer = true;
			if (!binding->shutting_down && payload->object_id != 0) {
				binding->deferred_object_entries.push_back(
						{ payload->object_id, payload->serial });
			}
		}
		delete payload;
		live_wrappers.fetch_sub(1, std::memory_order_acq_rel);
		if (binding != nullptr) {
			binding->in_wrapper_finalizer = false;
		}
	}

	static void variant_finalizer(JSRuntime *, JSValueConst value) {
		JSClassID class_id = 0;
		WrapperPayload *payload = static_cast<WrapperPayload *>(
				JS_GetAnyOpaque(value, &class_id));
		if (payload == nullptr) {
			return;
		}
		Impl *binding = payload->binding;
		if (binding != nullptr) {
			binding->in_wrapper_finalizer = true;
		}
		delete payload;
		live_wrappers.fetch_sub(1, std::memory_order_acq_rel);
		if (binding != nullptr) {
			binding->in_wrapper_finalizer = false;
		}
	}

	std::string exception_text(JSContext *exception_context) const {
		ScopedJSValue exception(exception_context, JS_GetException(exception_context));
		const char *characters = JS_ToCString(exception_context, exception.get());
		if (characters == nullptr) {
			ScopedJSValue conversion_exception(
					exception_context,
					JS_GetException(exception_context));
			return "unknown JavaScript exception";
		}
		const std::string result(characters);
		JS_FreeCString(exception_context, characters);
		return result;
	}

	void warn(const std::string &text) const noexcept {
		console_sink.write({ ConsoleLevel::WARNING, "<godot-binding>", text });
	}

	void clear_exception(JSContext *exception_context) const {
		if (JS_HasException(exception_context)) {
			ScopedJSValue exception(exception_context, JS_GetException(exception_context));
		}
	}

	std::string describe_value(JSContext *value_context, JSValueConst value) const {
		if (JS_IsUndefined(value)) {
			return "undefined";
		}
		if (JS_IsNull(value)) {
			return "null";
		}
		if (JS_IsBool(value)) {
			return "boolean";
		}
		if (JS_IsNumber(value)) {
			return "number";
		}
		if (JS_IsBigInt(value)) {
			return "bigint";
		}
		if (JS_IsString(value)) {
			return "string";
		}
		if (JS_IsFunction(value_context, value)) {
			return "function";
		}
		if (JS_IsArray(value)) {
			return "Array";
		}
		if (JS_IsArrayBuffer(value)) {
			return "ArrayBuffer";
		}
		if (JS_GetTypedArrayType(value) >= 0) {
			return "TypedArray";
		}
		if (JS_IsObject(value)) {
			WrapperPayload *payload = wrapper_payload(value);
			if (payload != nullptr) {
				if (payload->is_object()) {
					return payload->class_index < class_records.size()
							? class_records[payload->class_index].name
							: "Godot Object";
				}
				if (payload->builtin_index < generated::BUILTINS_COUNT) {
					return generated::BUILTINS[payload->builtin_index].name;
				}
			}
			return "object";
		}
		return "unknown";
	}

	WrapperPayload *wrapper_payload(JSValueConst value) const {
		if (!JS_IsObject(value)) {
			return nullptr;
		}
		const JSClassID class_id = JS_GetClassID(value);
		if (class_id == object_class_id) {
			return static_cast<WrapperPayload *>(JS_GetOpaque(value, object_class_id));
		}
		const auto iterator = builtin_index_by_class_id.find(class_id);
		if (iterator == builtin_index_by_class_id.end()) {
			return nullptr;
		}
		return static_cast<WrapperPayload *>(JS_GetOpaque(value, class_id));
	}

	GDExtensionObjectPtr validated_object(
			JSContext *call_context,
			JSValueConst value,
			const char *operation) const {
		WrapperPayload *payload = wrapper_payload(value);
		if (payload == nullptr || !payload->is_object()) {
			JS_ThrowTypeError(
					call_context,
					"%s requires a Godot Object receiver; received %s",
					operation,
					describe_value(call_context, value).c_str());
			return nullptr;
		}
		GDExtensionObjectPtr object =
				godot::gdextension_interface::object_get_instance_from_id(
						payload->object_id);
		if (object == nullptr) {
			JS_ThrowReferenceError(
					call_context,
					"%s cannot use freed Godot object %llu",
					operation,
					static_cast<unsigned long long>(payload->object_id));
			return nullptr;
		}
		return object;
	}

	// Resolves Object.get_class and Object.is_class from the generated
	// tables; both see the class names of other GDExtensions.
	void resolve_object_method_binds() {
		const auto object_class = class_index_by_name.find("Object");
		if (object_class == class_index_by_name.end()) {
			return;
		}
		const generated::BindingClass &binding_class = generated::CLASSES[object_class->second];
		const godot::StringName class_name("Object");
		for (std::uint32_t offset = 0; offset < binding_class.methods_count; ++offset) {
			const generated::BindingMethod &method =
					generated::METHODS[binding_class.methods_offset + offset];
			GDExtensionMethodBindPtr *target = std::strcmp(method.name, "get_class") == 0
					? &object_get_class
					: std::strcmp(method.name, "is_class") == 0
					? &object_is_class_method
					: nullptr;
			if (target != nullptr) {
				const godot::StringName method_name(method.name);
				*target = godot::gdextension_interface::classdb_get_method_bind(
						class_name._native_ptr(),
						method_name._native_ptr(),
						method.hash);
			}
		}
	}

	bool object_is_class(
			GDExtensionObjectPtr object,
			const char *class_name) const {
		if (object == nullptr) {
			return false;
		}
		const auto known = class_index_by_name.find(class_name);
		if (object_is_class_method != nullptr &&
				(known == class_index_by_name.end() || known->second >= generated::CLASSES_COUNT)) {
			// Class tags of GDExtension classes are their native parent's,
			// so ask Object.is_class() for anything outside the generated
			// tables.
			const godot::StringName name(class_name);
			const GDExtensionConstTypePtr arguments[] = { name._native_ptr() };
			GDExtensionBool result = 0;
			godot::gdextension_interface::object_method_bind_ptrcall(
					object_is_class_method,
					object,
					arguments,
					&result);
			return result != 0;
		}
		godot::StringName name(class_name);
		void *class_tag =
				godot::gdextension_interface::classdb_get_class_tag(
						name._native_ptr());
		return class_tag != nullptr &&
				godot::gdextension_interface::object_cast_to(
						object,
						class_tag) != nullptr;
	}

	std::size_t class_depth(std::uint32_t class_index) const {
		std::size_t depth = 0;
		while (class_index < generated::CLASSES_COUNT) {
			const char *parent = generated::CLASSES[class_index].inherits;
			if (parent == nullptr || parent[0] == '\0') {
				break;
			}
			const auto parent_index = class_index_by_name.find(parent);
			if (parent_index == class_index_by_name.end()) {
				break;
			}
			class_index = parent_index->second;
			++depth;
		}
		return depth;
	}

	// The class name of an object as ClassDB knows it. object_get_class_name
	// reports objects of other GDExtensions as their nearest native class,
	// so ask Object.get_class() (which returns the extension class name).
	bool object_class_name(GDExtensionObjectPtr object, std::string &class_name) {
		if (object_get_class != nullptr) {
			godot::String name;
			godot::gdextension_interface::object_method_bind_ptrcall(
					object_get_class,
					object,
					nullptr,
					name._native_ptr());
			class_name = standard_string(name);
			return !class_name.empty();
		}
		godot::StringName runtime_class_name;
		if (!godot::gdextension_interface::object_get_class_name(
					object,
					godot::gdextension_interface::library,
					runtime_class_name._native_ptr())) {
			return false;
		}
		class_name = standard_string(runtime_class_name);
		return true;
	}

	std::optional<std::uint32_t> class_index_for_object(
			GDExtensionObjectPtr object) {
		if (object == nullptr) {
			return std::nullopt;
		}
		std::string class_name;
		if (!object_class_name(object, class_name)) {
			return std::nullopt;
		}
		const auto exact = class_index_by_name.find(class_name);
		if (exact != class_index_by_name.end()) {
			return exact->second;
		}
		std::string error;
		const std::optional<std::uint32_t> registered =
				register_dynamic_class(class_name, error);
		if (registered.has_value()) {
			return registered;
		}
		clear_exception(context);
		warn("could not reflect Godot class " + class_name + ": " + error);
		// ClassDB does not describe the class: use the deepest generated
		// ancestor.
		std::optional<std::uint32_t> closest;
		std::size_t closest_depth = 0;
		for (std::uint32_t index = 0; index < generated::CLASSES_COUNT; ++index) {
			if (object_is_class(object, generated::CLASSES[index].name)) {
				const std::size_t depth = class_depth(index);
				if (!closest.has_value() || depth > closest_depth) {
					closest = index;
					closest_depth = depth;
				}
			}
		}
		return closest;
	}

	bool instantiate_class(
			const char *class_name,
			godot::Variant &result,
			std::string &error) const {
		if (!call_engine_singleton(
					"ClassDB",
					"instantiate",
					{ godot::StringName(class_name) },
					result,
					error)) {
			return false;
		}
		if (result.get_type() != godot::Variant::OBJECT ||
				godot::gdextension_interface::variant_get_object_instance_id(
						result._native_ptr()) == 0) {
			error = std::string("ClassDB could not instantiate ") + class_name;
			return false;
		}
		return true;
	}

	JSValue dereference_weak_reference(JSValueConst weak_reference) {
		ScopedJSValue dereference(
				context,
				JS_GetPropertyStr(context, weak_reference, "deref"));
		if (JS_IsException(dereference.get())) {
			return JS_EXCEPTION;
		}
		return JS_Call(context, dereference.get(), weak_reference, 0, nullptr);
	}

	JSValue wrap_object(
			const godot::Variant &value,
			JSValueConst prototype_override = JS_UNDEFINED,
			bool defer_members = false) {
		const std::uint64_t object_id =
				godot::gdextension_interface::variant_get_object_instance_id(
						value._native_ptr());
		GDExtensionObjectPtr object =
				godot::gdextension_interface::object_get_instance_from_id(object_id);
		if (object == nullptr) {
			return JS_NULL;
		}
		const auto cached = object_wrappers.find(object_id);
		if (cached != object_wrappers.end()) {
			ScopedJSValue existing(
					context,
					dereference_weak_reference(cached->second.weak_reference));
			if (JS_IsException(existing.get())) {
				return JS_EXCEPTION;
			}
			if (!JS_IsUndefined(existing.get())) {
				if (!JS_IsUndefined(prototype_override) &&
						JS_SetPrototype(context, existing.get(), prototype_override) < 0) {
					return JS_EXCEPTION;
				}
				return existing.release();
			}
			JS_FreeValue(context, cached->second.weak_reference);
			object_wrappers.erase(cached);
		}

		const std::optional<std::uint32_t> class_index = class_index_for_object(object);
		const auto object_class = class_index_by_name.find("Object");
		const std::uint32_t resolved_class_index = class_index.value_or(
				object_class == class_index_by_name.end() ? NO_INDEX : object_class->second);
		if (!defer_members && !ensure_class_ready(resolved_class_index)) {
			return JS_EXCEPTION;
		}
		JSValue prototype = !JS_IsUndefined(prototype_override)
				? prototype_override
				: resolved_class_index < class_prototypes.size()
				? class_prototypes[resolved_class_index]
				: JS_UNDEFINED;
		JSValue wrapper = JS_NewObjectProtoClass(context, prototype, object_class_id);
		if (JS_IsException(wrapper)) {
			return wrapper;
		}
		const std::uint64_t serial = next_wrapper_serial++;
		auto *payload = new WrapperPayload{
			this,
			value,
			NO_INDEX,
			resolved_class_index,
			object_id,
			serial,
		};
		JS_SetOpaque(wrapper, payload);
		live_wrappers.fetch_add(1, std::memory_order_acq_rel);

		JSValueConst arguments[] = { wrapper };
		ScopedJSValue weak_reference(
				context,
				JS_CallConstructor(
						context,
						weak_reference_constructor,
						1,
						arguments));
		if (JS_IsException(weak_reference.get())) {
			JS_FreeValue(context, wrapper);
			return JS_EXCEPTION;
		}
		object_wrappers.emplace(
				object_id,
				WeakObjectEntry{ weak_reference.release(), serial });
		return wrapper;
	}

	// `movable`, when given, is `value` itself and may be moved into the
	// wrapper instead of copied.
	JSValue wrap_builtin(
			const godot::Variant &value,
			std::uint32_t builtin_index,
			godot::Variant *movable = nullptr) {
		if (builtin_index >= builtin_class_ids.size() ||
				builtin_index >= builtin_prototypes.size()) {
			return JS_ThrowInternalError(context, "Godot builtin wrapper metadata is invalid");
		}
		// Read before `value` may be moved into the payload.
		const godot::Variant::Type type = value.get_type();
		const bool identity_container = type == godot::Variant::ARRAY ||
				type == godot::Variant::DICTIONARY;
		if (identity_container) {
			for (auto iterator = container_wrappers.begin();
					iterator != container_wrappers.end();) {
				ScopedJSValue existing(
						context,
						dereference_weak_reference(iterator->weak_reference));
				if (JS_IsException(existing.get())) {
					return JS_EXCEPTION;
				}
				if (JS_IsUndefined(existing.get())) {
					JS_FreeValue(context, iterator->weak_reference);
					iterator = container_wrappers.erase(iterator);
					continue;
				}
				WrapperPayload *existing_payload = wrapper_payload(existing.get());
				if (existing_payload != nullptr &&
						godot::UtilityFunctions::is_same(existing_payload->value, value)) {
					return existing.release();
				}
				++iterator;
			}
		}
		JSValue wrapper = JS_NewObjectProtoClass(
				context,
				builtin_prototypes[builtin_index],
				builtin_class_ids[builtin_index]);
		if (JS_IsException(wrapper)) {
			return wrapper;
		}
		const std::uint64_t serial = identity_container ? next_wrapper_serial++ : 0;
		auto *payload = movable != nullptr
				? new WrapperPayload{
					  this,
					  std::move(*movable),
					  builtin_index,
					  NO_INDEX,
					  0,
					  serial,
				  }
				: new WrapperPayload{
					  this,
					  value,
					  builtin_index,
					  NO_INDEX,
					  0,
					  serial,
				  };
		JS_SetOpaque(wrapper, payload);
		live_wrappers.fetch_add(1, std::memory_order_acq_rel);
		if (identity_container) {
			JSValueConst arguments[] = { wrapper };
			ScopedJSValue weak_reference(
					context,
					JS_CallConstructor(
							context,
							weak_reference_constructor,
							1,
							arguments));
			if (JS_IsException(weak_reference.get())) {
				JS_FreeValue(context, wrapper);
				return JS_EXCEPTION;
			}
			container_wrappers.push_back(
					{ weak_reference.release(), serial });
		}
		if (type == godot::Variant::STRING_NAME || type == godot::Variant::NODE_PATH ||
				type == godot::Variant::RID) {
			// Frozen: these wrappers have no own properties (no indexing, no
			// keys), so making them non-extensible freezes them, without the
			// property walk of JS_FreezeObject.
			if (JS_PreventExtensions(context, wrapper) < 0) {
				JS_FreeValue(context, wrapper);
				return JS_EXCEPTION;
			}
		}
		return wrapper;
	}

	JSValue from_variant(const godot::Variant &value) {
		return from_variant_value(value, nullptr);
	}

	// For a result that is not needed afterwards: a value-type result is
	// moved into its wrapper.
	JSValue from_variant(godot::Variant &&value) {
		return from_variant_value(value, &value);
	}

	JSValue from_variant_value(const godot::Variant &value, godot::Variant *movable) {
		const godot::Variant::Type type = value.get_type();
		switch (type) {
			case godot::Variant::NIL:
				return JS_NULL;
			case godot::Variant::BOOL:
				return JS_NewBool(context, static_cast<bool>(value));
			case godot::Variant::INT:
				return javascript_integer(context, static_cast<std::int64_t>(value));
			case godot::Variant::FLOAT:
				return JS_NewFloat64(context, static_cast<double>(value));
			case godot::Variant::STRING:
				return javascript_string(context, static_cast<godot::String>(value));
			case godot::Variant::OBJECT:
				return wrap_object(value);
			default:
				break;
		}
		const std::size_t type_index = static_cast<std::size_t>(type);
		if (type_index >= builtin_index_by_variant_type.size() ||
				builtin_index_by_variant_type[type_index] < 0) {
			return JS_ThrowPlainError(
					context,
					"Godot Variant type %d has no generated JavaScript wrapper",
					static_cast<int>(type));
		}
		return wrap_builtin(
				value,
				static_cast<std::uint32_t>(builtin_index_by_variant_type[type_index]),
				movable);
	}

	bool construct_variant(
			godot::Variant::Type type,
			const std::vector<godot::Variant> &arguments,
			godot::Variant &result,
			std::string &error) const {
		const godot::Variant *inline_pointers[ArgumentBuffer::INLINE_CAPACITY];
		std::vector<const godot::Variant *> heap_pointers;
		const godot::Variant **argument_pointers = inline_pointers;
		if (arguments.size() > ArgumentBuffer::INLINE_CAPACITY) {
			heap_pointers.resize(arguments.size());
			argument_pointers = heap_pointers.data();
		}
		for (std::size_t index = 0; index < arguments.size(); ++index) {
			argument_pointers[index] = &arguments[index];
		}
		GDExtensionCallError call_error{};
		alignas(godot::Variant) std::byte storage[sizeof(godot::Variant)]{};
		godot::gdextension_interface::variant_construct(
				static_cast<GDExtensionVariantType>(type),
				storage,
				reinterpret_cast<GDExtensionConstVariantPtr *>(argument_pointers),
				static_cast<std::int32_t>(arguments.size()),
				&call_error);
		if (call_error.error == GDEXTENSION_CALL_OK) {
			result = godot::Variant(
					reinterpret_cast<GDExtensionConstVariantPtr>(storage));
			godot::gdextension_interface::variant_destroy(storage);
			return true;
		}
		godot::gdextension_interface::variant_destroy(storage);
		error = std::string(godot_call_error_name(call_error.error)) +
				" (argument=" + std::to_string(call_error.argument) +
				", expected_variant_type=" + std::to_string(call_error.expected) + ")";
		return false;
	}

	bool javascript_string_value(
			JSContext *conversion_context,
			JSValueConst value,
			godot::String &result,
			std::string &error) const {
		if (!JS_IsString(value)) {
			error = "expected string; received " + describe_value(conversion_context, value);
			return false;
		}
		std::size_t length = 0;
		const char *characters = JS_ToCStringLen(conversion_context, &length, value);
		if (characters == nullptr) {
			error = exception_text(conversion_context);
			return false;
		}
		result = godot::String::utf8(characters, static_cast<std::int64_t>(length));
		JS_FreeCString(conversion_context, characters);
		return true;
	}

	bool number_to_integer(
			JSContext *conversion_context,
			JSValueConst value,
			std::int64_t &result,
			std::string &error) const {
		if (JS_IsBigInt(value)) {
			if (JS_ToBigInt64(conversion_context, &result, value) < 0) {
				error = exception_text(conversion_context);
				return false;
			}
			return true;
		}
		if (!JS_IsNumber(value)) {
			error = "expected integral number or bigint; received " +
					describe_value(conversion_context, value);
			return false;
		}
		double numeric = 0;
		if (JS_ToFloat64(conversion_context, &numeric, value) < 0) {
			error = exception_text(conversion_context);
			return false;
		}
		if (!std::isfinite(numeric) || std::trunc(numeric) != numeric ||
				numeric < static_cast<double>(std::numeric_limits<std::int64_t>::min()) ||
				numeric > static_cast<double>(std::numeric_limits<std::int64_t>::max())) {
			error = "expected finite signed 64-bit integer; received number";
			return false;
		}
		result = static_cast<std::int64_t>(numeric);
		return true;
	}

	bool convert_javascript_array(
			JSContext *conversion_context,
			JSValueConst value,
			godot::Array &result,
			std::string &error,
			std::size_t depth) {
		if (!JS_IsArray(value) && JS_GetTypedArrayType(value) < 0) {
			error = "expected Array or TypedArray; received " +
					describe_value(conversion_context, value);
			return false;
		}
		std::int64_t length = 0;
		if (JS_GetLength(conversion_context, value, &length) < 0) {
			error = exception_text(conversion_context);
			return false;
		}
		if (length < 0 || length > std::numeric_limits<std::int32_t>::max()) {
			error = "JavaScript array length exceeds the Godot Array limit";
			return false;
		}
		result.resize(length);
		for (std::int64_t index = 0; index < length; ++index) {
			ScopedJSValue item(
					conversion_context,
					JS_GetPropertyUint32(
							conversion_context,
							value,
							static_cast<std::uint32_t>(index)));
			if (JS_IsException(item.get())) {
				error = exception_text(conversion_context);
				return false;
			}
			godot::Variant converted;
			if (!to_variant(
						conversion_context,
						item.get(),
						"Variant",
						converted,
						error,
						depth + 1)) {
				error = "array element " + std::to_string(index) + ": " + error;
				return false;
			}
			result[index] = converted;
		}
		return true;
	}

	bool convert_javascript_array_buffer(
			JSContext *conversion_context,
			JSValueConst value,
			godot::PackedByteArray &result,
			std::string &error) const {
		if (!JS_IsArrayBuffer(value)) {
			error = "expected ArrayBuffer; received " +
					describe_value(conversion_context, value);
			return false;
		}
		std::size_t length = 0;
		std::uint8_t *bytes = JS_GetArrayBuffer(conversion_context, &length, value);
		if (bytes == nullptr && length != 0) {
			error = exception_text(conversion_context);
			return false;
		}
		if (length > static_cast<std::size_t>(std::numeric_limits<std::int64_t>::max())) {
			error = "ArrayBuffer length exceeds the PackedByteArray limit";
			return false;
		}
		if (result.resize(static_cast<std::int64_t>(length)) != godot::OK) {
			error = "Godot could not allocate the PackedByteArray";
			return false;
		}
		if (length != 0) {
			std::memcpy(result.ptrw(), bytes, length);
		}
		return true;
	}

	bool convert_javascript_dictionary(
			JSContext *conversion_context,
			JSValueConst value,
			godot::Dictionary &result,
			std::string &error,
			std::size_t depth) {
		if (!JS_IsObject(value) || JS_IsArray(value) || JS_IsFunction(conversion_context, value) ||
				JS_GetTypedArrayType(value) >= 0 || wrapper_payload(value) != nullptr) {
			error = "expected plain object; received " + describe_value(conversion_context, value);
			return false;
		}
		JSPropertyEnum *properties = nullptr;
		std::uint32_t property_count = 0;
		if (JS_GetOwnPropertyNames(
					conversion_context,
					&properties,
					&property_count,
					value,
					JS_GPN_STRING_MASK | JS_GPN_ENUM_ONLY) < 0) {
			error = exception_text(conversion_context);
			return false;
		}
		const auto release_properties = [&]() {
			for (std::uint32_t index = 0; index < property_count; ++index) {
				JS_FreeAtom(conversion_context, properties[index].atom);
			}
			js_free(conversion_context, properties);
			properties = nullptr;
		};
		for (std::uint32_t index = 0; index < property_count; ++index) {
			std::size_t key_length = 0;
			const char *key = JS_AtomToCStringLen(
					conversion_context,
					&key_length,
					properties[index].atom);
			if (key == nullptr) {
				release_properties();
				error = exception_text(conversion_context);
				return false;
			}
			const std::string key_string(key, key_length);
			JS_FreeCString(conversion_context, key);
			ScopedJSValue item(
					conversion_context,
					JS_GetProperty(
							conversion_context,
							value,
							properties[index].atom));
			if (JS_IsException(item.get())) {
				release_properties();
				error = exception_text(conversion_context);
				return false;
			}
			godot::Variant converted;
			if (!to_variant(
						conversion_context,
						item.get(),
						"Variant",
						converted,
						error,
						depth + 1)) {
				release_properties();
				error = "dictionary property '" + key_string + "': " + error;
				return false;
			}
			result[godot_string(key_string)] = converted;
		}
		release_properties();
		return true;
	}

	std::shared_ptr<CallbackRoot> create_callback_root(
			JSContext *conversion_context,
			JSValueConst target,
			JSValueConst function,
			std::uint64_t target_object_id) {
		int function_length = 0;
		ScopedJSValue length_value(
				conversion_context,
				JS_GetPropertyStr(conversion_context, function, "length"));
		if (!JS_IsException(length_value.get())) {
			std::int32_t converted_length = 0;
			if (JS_ToInt32(conversion_context, &converted_length, length_value.get()) >= 0) {
				function_length = std::max(0, converted_length);
			} else {
				clear_exception(conversion_context);
			}
		}
		auto root = std::make_shared<CallbackRoot>();
		root->binding = this;
		root->released_elsewhere = released_elsewhere;
		root->owner_thread = owner_thread;
		root->target = JS_DupValue(conversion_context, target);
		root->function = JS_DupValue(conversion_context, function);
		root->serial = next_callback_serial.fetch_add(1, std::memory_order_relaxed);
		root->target_object_id = target_object_id;
		root->argument_count = function_length;
		callback_roots.emplace_back(root);
		live_callback_roots.fetch_add(1, std::memory_order_acq_rel);
		return root;
	}

	bool javascript_callable(
			JSContext *conversion_context,
			JSValueConst value,
			godot::Variant &result,
			std::string &error) {
		WrapperPayload *payload = wrapper_payload(value);
		if (payload != nullptr &&
				payload->value.get_type() == godot::Variant::CALLABLE) {
			result = payload->value;
			return true;
		}
		if (!JS_IsFunction(conversion_context, value)) {
			error = "expected Callable wrapper or JavaScript function; received " +
					describe_value(conversion_context, value);
			return false;
		}
		std::shared_ptr<CallbackRoot> root = create_callback_root(
				conversion_context,
				JS_UNDEFINED,
				value,
				0);
		result = godot::Callable(memnew(JavaScriptCallable(std::move(root))));
		return true;
	}

	bool to_variant(
			JSContext *conversion_context,
			JSValueConst value,
			const std::string &expected_type,
			godot::Variant &result,
			std::string &error,
			std::size_t depth = 0) {
		if (depth > MAX_CONVERSION_DEPTH) {
			error = "Variant conversion exceeded the maximum nesting depth of 64";
			return false;
		}
		WrapperPayload *payload = wrapper_payload(value);
		if (payload != nullptr) {
			GDExtensionObjectPtr object = payload->is_object()
					? godot::gdextension_interface::object_get_instance_from_id(
							  payload->object_id)
					: nullptr;
			if (payload->is_object() && object == nullptr) {
				error = "Godot object wrapper refers to an object that has already been freed";
				return false;
			}
			if (expected_type == "Variant" || expected_type.empty()) {
				result = payload->value;
				return true;
			}
			if (expected_type == "Object" || class_index_by_name.count(expected_type) > 0) {
				if (!payload->is_object()) {
					error = "expected " + expected_type + "; received " +
							describe_value(conversion_context, value);
					return false;
				}
				if (expected_type != "Object" &&
						!object_is_class(object, expected_type.c_str())) {
					error = "expected " + expected_type + "; received " +
							describe_value(conversion_context, value);
					return false;
				}
				result = payload->value;
				return true;
			}
			// Typed arrays and dictionaries take Godot Array and Dictionary
			// values, like JavaScript arrays and objects: Godot checks the
			// elements when it assigns them.
			const auto builtin = builtin_index_by_name.find(
					starts_with(expected_type, "typedarray::")
							? std::string("Array")
							: starts_with(expected_type, "typeddictionary::")
							? std::string("Dictionary")
							: expected_type);
			if (builtin != builtin_index_by_name.end()) {
				const godot::Variant::Type expected_variant_type =
						static_cast<godot::Variant::Type>(
								generated::BUILTINS[builtin->second].variant_type);
				if (payload->value.get_type() == expected_variant_type) {
					result = payload->value;
					return true;
				}
				if (godot::Variant::can_convert_strict(
							payload->value.get_type(),
							expected_variant_type)) {
					std::vector<godot::Variant> arguments{ payload->value };
					return construct_variant(expected_variant_type, arguments, result, error);
				}
			}
			error = "expected " + expected_type + "; received " +
					describe_value(conversion_context, value);
			return false;
		}

		if (expected_type == "Variant" || expected_type.empty()) {
			if (JS_IsUndefined(value) || JS_IsNull(value)) {
				result = godot::Variant();
				return true;
			}
			if (JS_IsBool(value)) {
				result = static_cast<bool>(JS_ToBool(conversion_context, value));
				return true;
			}
			if (JS_IsBigInt(value)) {
				std::int64_t integer = 0;
				if (!number_to_integer(conversion_context, value, integer, error)) {
					return false;
				}
				result = integer;
				return true;
			}
			if (JS_IsNumber(value)) {
				double numeric = 0;
				if (JS_ToFloat64(conversion_context, &numeric, value) < 0) {
					error = exception_text(conversion_context);
					return false;
				}
				if (std::isfinite(numeric) && std::trunc(numeric) == numeric &&
						numeric >= static_cast<double>(std::numeric_limits<std::int64_t>::min()) &&
						numeric <= static_cast<double>(std::numeric_limits<std::int64_t>::max())) {
					result = static_cast<std::int64_t>(numeric);
				} else {
					result = numeric;
				}
				return true;
			}
			if (JS_IsString(value)) {
				godot::String converted;
				if (!javascript_string_value(
							conversion_context,
							value,
							converted,
							error)) {
					return false;
				}
				result = converted;
				return true;
			}
			if (JS_IsFunction(conversion_context, value)) {
				return javascript_callable(conversion_context, value, result, error);
			}
			if (JS_IsArrayBuffer(value)) {
				godot::PackedByteArray converted;
				if (!convert_javascript_array_buffer(
							conversion_context,
							value,
							converted,
							error)) {
					return false;
				}
				result = converted;
				return true;
			}
			if (JS_IsArray(value) || JS_GetTypedArrayType(value) >= 0) {
				godot::Array converted;
				if (!convert_javascript_array(
							conversion_context,
							value,
							converted,
							error,
							depth)) {
					return false;
				}
				result = converted;
				return true;
			}
			if (JS_IsObject(value)) {
				godot::Dictionary converted;
				if (!convert_javascript_dictionary(
							conversion_context,
							value,
							converted,
							error,
							depth)) {
					return false;
				}
				result = converted;
				return true;
			}
			error = "unsupported JavaScript value for Variant conversion";
			return false;
		}

		if (expected_type == "bool") {
			if (!JS_IsBool(value)) {
				error = "expected bool; received " + describe_value(conversion_context, value);
				return false;
			}
			result = static_cast<bool>(JS_ToBool(conversion_context, value));
			return true;
		}
		if (expected_type == "int" || starts_with(expected_type, "enum::") ||
				starts_with(expected_type, "bitfield::")) {
			std::int64_t integer = 0;
			if (!number_to_integer(conversion_context, value, integer, error)) {
				return false;
			}
			result = integer;
			return true;
		}
		if (expected_type == "float") {
			if (!JS_IsNumber(value) && !JS_IsBigInt(value)) {
				error = "expected float; received " + describe_value(conversion_context, value);
				return false;
			}
			double numeric = 0;
			if (JS_ToFloat64(conversion_context, &numeric, value) < 0) {
				error = exception_text(conversion_context);
				return false;
			}
			result = numeric;
			return true;
		}
		if (expected_type == "String") {
			godot::String converted;
			if (!javascript_string_value(
						conversion_context,
						value,
						converted,
						error)) {
				return false;
			}
			result = converted;
			return true;
		}
		if (expected_type == "StringName" || expected_type == "NodePath") {
			godot::String converted;
			if (!javascript_string_value(
						conversion_context,
						value,
						converted,
						error)) {
				return false;
			}
			result = expected_type == "StringName"
					? godot::Variant(godot::StringName(converted))
					: godot::Variant(godot::NodePath(converted));
			return true;
		}
		if (expected_type == "Callable") {
			return javascript_callable(conversion_context, value, result, error);
		}
		if (expected_type == "Array" || starts_with(expected_type, "typedarray::")) {
			godot::Array converted;
			if (!convert_javascript_array(
						conversion_context,
						value,
						converted,
						error,
						depth)) {
				return false;
			}
			result = converted;
			return true;
		}
		if (expected_type == "Dictionary" || starts_with(expected_type, "typeddictionary::")) {
			godot::Dictionary converted;
			if (!convert_javascript_dictionary(
						conversion_context,
						value,
						converted,
						error,
						depth)) {
				return false;
			}
			result = converted;
			return true;
		}
		if (expected_type == "Object" || class_index_by_name.count(expected_type) > 0) {
			if (JS_IsNull(value) || JS_IsUndefined(value)) {
				result = godot::Variant();
				return true;
			}
			error = "expected " + expected_type + " object wrapper; received " +
					describe_value(conversion_context, value);
			return false;
		}

		const auto builtin = builtin_index_by_name.find(expected_type);
		if (builtin != builtin_index_by_name.end()) {
			const godot::Variant::Type target_type = static_cast<godot::Variant::Type>(
					generated::BUILTINS[builtin->second].variant_type);
			if (target_type == godot::Variant::PACKED_BYTE_ARRAY &&
					JS_IsArrayBuffer(value)) {
				godot::PackedByteArray converted;
				if (!convert_javascript_array_buffer(
							conversion_context,
							value,
							converted,
							error)) {
					return false;
				}
				result = converted;
				return true;
			}
			if (is_packed_variant_type(target_type) &&
					(JS_IsArray(value) || JS_GetTypedArrayType(value) >= 0)) {
				godot::Array converted;
				if (!convert_javascript_array(
							conversion_context,
							value,
							converted,
							error,
							depth)) {
					return false;
				}
				return construct_variant(
						target_type,
						std::vector<godot::Variant>{ converted },
						result,
						error);
			}
		}

		error = "unsupported conversion to " + expected_type + " from " +
				describe_value(conversion_context, value);
		return false;
	}

	const godot::StringName &class_godot_name(std::uint32_t class_index) {
		ClassRecord &record = class_records[class_index];
		if (!record.godot_name_ready) {
			record.godot_name = godot::StringName(godot_string(record.name));
			record.godot_name_ready = true;
		}
		return record.godot_name;
	}

	GeneratedMethodState &generated_method_state(std::uint32_t method_index) {
		std::unique_ptr<GeneratedMethodState> &state =
				generated_method_states[method_index];
		if (state == nullptr) {
			state = std::make_unique<GeneratedMethodState>();
			state->method_name = godot::StringName(generated::METHODS[method_index].name);
		}
		return *state;
	}

	GeneratedPropertyState &generated_property_state(std::uint32_t property_index) {
		std::unique_ptr<GeneratedPropertyState> &state =
				generated_property_states[property_index];
		if (state == nullptr) {
			const generated::BindingProperty &property = generated::PROPERTIES[property_index];
			state = std::make_unique<GeneratedPropertyState>();
			state->name = godot::StringName(property.name);
			state->value_type = generated_property_value_type(property.type);
			state->value_kind = parse_argument_type(state->value_type.c_str());
		}
		return *state;
	}

	const godot::StringName &builtin_member_name(std::uint32_t member_index) {
		std::unique_ptr<godot::StringName> &name = builtin_member_names[member_index];
		if (name == nullptr) {
			name = std::make_unique<godot::StringName>(
					generated::BUILTIN_MEMBERS[member_index].name);
		}
		return *name;
	}

	// The method bind for a call: resolved once when `cache` is given (engine
	// classes), otherwise looked up on every call.
	static GDExtensionMethodBindPtr method_bind_for(
			const godot::StringName &class_name,
			const godot::StringName &method_name,
			std::uint32_t hash,
			MethodBindCache *cache) {
		if (cache != nullptr && cache->resolved) {
			return cache->method_bind;
		}
		GDExtensionMethodBindPtr method_bind =
				godot::gdextension_interface::classdb_get_method_bind(
						class_name._native_ptr(),
						method_name._native_ptr(),
						hash);
		if (cache != nullptr) {
			cache->method_bind = method_bind;
			cache->resolved = true;
		}
		return method_bind;
	}

	MethodView method_view(
			const generated::BindingMethod &method,
			const char *owner_name) {
		MethodView view;
		view.owner_name = owner_name;
		view.name = method.name;
		view.flags = method.flags;
		view.arguments_count = method.arguments_count;
		view.required_arguments_count = method.required_arguments_count;
		view.generated_arguments = &generated::ARGUMENTS[method.arguments_offset];
		if (method.arguments_offset + method.arguments_count <= generated_argument_types.size()) {
			view.argument_types = &generated_argument_types[method.arguments_offset];
		}
		return view;
	}

	MethodView method_view(const DynamicMethod &method) const {
		MethodView view;
		view.owner_name = class_records[method.owner].name.c_str();
		view.name = method.name.c_str();
		view.flags = method.flags;
		view.arguments_count = static_cast<std::uint16_t>(method.arguments.size());
		view.required_arguments_count = method.required_arguments_count;
		view.reflected_arguments = method.arguments.data();
		if (method.argument_types.size() != method.arguments.size()) {
			method.argument_types.assign(method.arguments.size(), ArgumentType{});
		}
		view.argument_types = method.argument_types.data();
		return view;
	}

	ArgumentType parse_argument_type(const char *type) const {
		ArgumentType parsed;
		parsed.kind = ArgumentKind::SLOW;
		const std::string name(type);
		if (name == "Variant") {
			parsed.kind = ArgumentKind::VARIANT;
		} else if (name == "bool") {
			parsed.kind = ArgumentKind::BOOL;
		} else if (name == "int" || starts_with(name, "enum::") ||
				starts_with(name, "bitfield::")) {
			parsed.kind = ArgumentKind::INT;
		} else if (name == "float") {
			parsed.kind = ArgumentKind::FLOAT;
		} else if (name == "String") {
			parsed.kind = ArgumentKind::STRING;
			parsed.variant_type = godot::Variant::STRING;
		} else if (name == "StringName") {
			parsed.kind = ArgumentKind::STRING_NAME;
			parsed.variant_type = godot::Variant::STRING_NAME;
		} else if (name == "NodePath") {
			parsed.kind = ArgumentKind::NODE_PATH;
			parsed.variant_type = godot::Variant::NODE_PATH;
		} else if (name == "Object") {
			parsed.kind = ArgumentKind::OBJECT;
		} else if (const auto known_class = class_index_by_name.find(name);
				known_class != class_index_by_name.end()) {
			parsed.kind = ArgumentKind::OBJECT;
			parsed.class_index = known_class->second;
		} else if (starts_with(name, "typedarray::")) {
			parsed.kind = ArgumentKind::BUILTIN;
			parsed.variant_type = godot::Variant::ARRAY;
		} else if (starts_with(name, "typeddictionary::")) {
			parsed.kind = ArgumentKind::BUILTIN;
			parsed.variant_type = godot::Variant::DICTIONARY;
		} else if (const auto builtin = builtin_index_by_name.find(name);
				builtin != builtin_index_by_name.end()) {
			const auto variant_type = static_cast<godot::Variant::Type>(
					generated::BUILTINS[builtin->second].variant_type);
			if (variant_type != godot::Variant::NIL) {
				parsed.kind = ArgumentKind::BUILTIN;
				parsed.variant_type = variant_type;
			}
		}
		return parsed;
	}

	const ArgumentType &generated_argument_type(std::uint32_t argument_index) {
		ArgumentType &type = generated_argument_types[argument_index];
		if (type.kind == ArgumentKind::UNPARSED) {
			type = parse_argument_type(generated::ARGUMENTS[argument_index].type);
		}
		return type;
	}

	const ArgumentType &argument_type(const MethodView &method, int index) {
		static const ArgumentType vararg_type{ ArgumentKind::VARIANT };
		static const ArgumentType slow_type{ ArgumentKind::SLOW };
		if (index >= static_cast<int>(method.arguments_count)) {
			return vararg_type;
		}
		if (method.argument_types == nullptr) {
			return slow_type;
		}
		ArgumentType &type = method.argument_types[index];
		if (type.kind == ArgumentKind::UNPARSED) {
			type = parse_argument_type(method.argument_type(index));
		}
		return type;
	}

	// How the result of a method returning `type` is read after a ptrcall.
	// Methods returning a RefCounted class hand over a reference (Ref<T>),
	// so they keep the Variant call.
	ReturnType parse_return_type(const char *type) const {
		ReturnType parsed;
		const std::string name(type == nullptr ? "" : type);
		if (name.empty()) {
			parsed.kind = ReturnKind::VOID;
		} else if (name == "Variant") {
			parsed.kind = ReturnKind::VARIANT;
		} else if (name == "bool") {
			parsed.kind = ReturnKind::BOOL;
		} else if (name == "int" || starts_with(name, "enum::") ||
				starts_with(name, "bitfield::")) {
			parsed.kind = ReturnKind::INT;
		} else if (name == "float") {
			parsed.kind = ReturnKind::FLOAT;
		} else if (name == "String") {
			parsed.kind = ReturnKind::STRING;
		} else if (name == "Object") {
			parsed.kind = ReturnKind::OBJECT;
		} else if (const auto known_class = class_index_by_name.find(name);
				known_class != class_index_by_name.end()) {
			const std::uint32_t class_index = known_class->second;
			if (class_index < generated::CLASSES_COUNT &&
					!generated::CLASSES[class_index].is_refcounted) {
				parsed.kind = ReturnKind::OBJECT;
			}
		} else if (starts_with(name, "typedarray::")) {
			parsed.kind = ReturnKind::BUILTIN;
			parsed.variant_type = godot::Variant::ARRAY;
		} else if (starts_with(name, "typeddictionary::")) {
			parsed.kind = ReturnKind::BUILTIN;
			parsed.variant_type = godot::Variant::DICTIONARY;
		} else if (const auto builtin = builtin_index_by_name.find(name);
				builtin != builtin_index_by_name.end()) {
			const auto variant_type = static_cast<godot::Variant::Type>(
					generated::BUILTINS[builtin->second].variant_type);
			if (variant_type != godot::Variant::NIL) {
				parsed.kind = ReturnKind::BUILTIN;
				parsed.variant_type = variant_type;
			}
		}
		return parsed;
	}

	bool ptrcall_available() const {
		return !variant_internal_getters.empty();
	}

	// Whether a generated class method may be called with ptrcall when every
	// declared argument is given: an instance method of an engine class
	// that is not vararg or virtual, with only argument and return types
	// whose ptrcall encoding is known (the encoding godot-cpp uses).
	bool generated_method_ptrcall(
			std::uint32_t method_index,
			const MethodView &view,
			GeneratedMethodState &state) {
		if (state.ptrcall != PtrcallSupport::UNKNOWN) {
			return state.ptrcall == PtrcallSupport::YES;
		}
		const generated::BindingMethod &method = generated::METHODS[method_index];
		const bool supported = method.owner_kind == generated::BindingOwnerKind::CLASS &&
				(method.flags & (METHOD_STATIC | METHOD_VARARG | METHOD_VIRTUAL)) == 0 &&
				ptrcall_signature(view, state.return_type, method.return_type, true);
		state.ptrcall = supported ? PtrcallSupport::YES : PtrcallSupport::NO;
		return supported;
	}

	void *generated_class_tag(std::uint32_t class_index) {
		if (generated_class_tag_resolved[class_index] == 0U) {
			const godot::StringName &name = class_godot_name(class_index);
			generated_class_tags[class_index] =
					godot::gdextension_interface::classdb_get_class_tag(
							name._native_ptr());
			generated_class_tag_resolved[class_index] = 1U;
		}
		return generated_class_tags[class_index];
	}

	// object_is_class for a parsed OBJECT argument type, with the class tag
	// of a generated class looked up once.
	bool object_has_argument_class(GDExtensionObjectPtr object, const ArgumentType &type) {
		if (type.class_index == NO_INDEX) {
			return true;
		}
		if (type.class_index < generated::CLASSES_COUNT &&
				type.class_index < generated_class_tags.size()) {
			void *class_tag = generated_class_tag(type.class_index);
			return class_tag != nullptr &&
					godot::gdextension_interface::object_cast_to(object, class_tag) != nullptr;
		}
		return object_is_class(object, class_records[type.class_index].name.c_str());
	}

	// The live Godot object of an argument for a parsed OBJECT type: true
	// with `object` set (nullptr for null and undefined), false when the
	// value is not one (to_variant then reports why).
	bool object_argument(
			JSValueConst value,
			const ArgumentType &type,
			GDExtensionObjectPtr &object,
			WrapperPayload *&payload) {
		if (JS_IsNull(value) || JS_IsUndefined(value)) {
			object = nullptr;
			payload = nullptr;
			return true;
		}
		payload = wrapper_payload(value);
		if (payload == nullptr || !payload->is_object()) {
			return false;
		}
		object = godot::gdextension_interface::object_get_instance_from_id(
				payload->object_id);
		return object != nullptr && object_has_argument_class(object, type);
	}

	// A JavaScript number as a Godot int, with the checks of
	// number_to_integer; false for anything else (bigint included).
	static bool plain_integer(JSValueConst value, std::int64_t &result) {
		if (!JS_IsNumber(value)) {
			return false;
		}
		if (JS_VALUE_GET_TAG(value) == JS_TAG_INT) {
			result = JS_VALUE_GET_INT(value);
			return true;
		}
		const double numeric = JS_VALUE_GET_FLOAT64(value);
		if (!std::isfinite(numeric) || std::trunc(numeric) != numeric ||
				numeric < static_cast<double>(std::numeric_limits<std::int64_t>::min()) ||
				numeric > static_cast<double>(std::numeric_limits<std::int64_t>::max())) {
			return false;
		}
		result = static_cast<std::int64_t>(numeric);
		return true;
	}

	static double plain_number(JSValueConst value) {
		return JS_VALUE_GET_TAG(value) == JS_TAG_INT
				? static_cast<double>(JS_VALUE_GET_INT(value))
				: JS_VALUE_GET_FLOAT64(value);
	}

	// to_variant for the common cases of a parsed argument type, with the
	// same result. `emit(source)` receives what the Variant is constructed
	// from (so a caller can construct it in place). False when it does not
	// handle the value (the caller then uses to_variant, which also reports
	// errors); `emit` is then not called.
	template <typename Emit>
	bool fast_argument(
			JSContext *conversion_context,
			JSValueConst value,
			const ArgumentType &type,
			Emit &&emit) {
		switch (type.kind) {
			case ArgumentKind::BOOL:
				if (!JS_IsBool(value)) {
					return false;
				}
				emit(JS_VALUE_GET_BOOL(value) != 0);
				return true;
			case ArgumentKind::INT: {
				std::int64_t integer = 0;
				if (!plain_integer(value, integer)) {
					return false;
				}
				emit(integer);
				return true;
			}
			case ArgumentKind::FLOAT:
				if (!JS_IsNumber(value)) {
					return false;
				}
				emit(plain_number(value));
				return true;
			case ArgumentKind::STRING:
			case ArgumentKind::STRING_NAME:
			case ArgumentKind::NODE_PATH: {
				if (!JS_IsString(value)) {
					return false;
				}
				if (const godot::Variant *cached = cached_string_variant(value, type.kind)) {
					emit(*cached);
					return true;
				}
				godot::Variant converted;
				if (!javascript_string_variant(conversion_context, value, type.kind, converted)) {
					return false;
				}
				emit(std::move(converted));
				return true;
			}
			case ArgumentKind::OBJECT: {
				GDExtensionObjectPtr object = nullptr;
				WrapperPayload *payload = nullptr;
				if (!object_argument(value, type, object, payload)) {
					return false;
				}
				if (payload == nullptr) {
					emit(godot::Variant());
				} else {
					emit(payload->value);
				}
				return true;
			}
			case ArgumentKind::BUILTIN: {
				WrapperPayload *payload = wrapper_payload(value);
				if (payload == nullptr || payload->is_object() ||
						payload->value.get_type() != type.variant_type) {
					return false;
				}
				emit(payload->value);
				return true;
			}
			default:
				return false;
		}
	}

	bool fast_argument_variant(
			JSContext *conversion_context,
			JSValueConst value,
			const ArgumentType &type,
			godot::Variant &result) {
		return fast_argument(conversion_context, value, type, [&](auto &&source) {
			result = godot::Variant(std::forward<decltype(source)>(source));
		});
	}

	// fast_argument into the next slot of `buffer` (constructed in place).
	bool fast_argument_into(
			JSContext *conversion_context,
			JSValueConst value,
			const ArgumentType &type,
			ArgumentBuffer &buffer) {
		return fast_argument(conversion_context, value, type, [&](auto &&source) {
			buffer.emplace(std::forward<decltype(source)>(source));
		});
	}

	// The cache slot of a JavaScript string converted to `kind`.
	StringConversionEntry &string_conversion_slot(JSValueConst value, ArgumentKind kind) {
		const auto address = reinterpret_cast<std::uintptr_t>(JS_VALUE_GET_PTR(value));
		return string_conversions[
				((address >> 4U) ^ static_cast<std::uintptr_t>(kind)) & (STRING_CONVERSION_SLOTS - 1U)];
	}

	// A JavaScript string converted earlier to a Godot String, StringName
	// or NodePath (valid until the next conversion), or null. The last
	// conversions of short strings are kept by string identity (the cache
	// holds a reference, so an entry's string cannot be freed and its
	// address reused; JavaScript strings are immutable), which spares the
	// UTF-8 decoding and, for StringName, the lookup in Godot's global table.
	const godot::Variant *cached_string_variant(JSValueConst value, ArgumentKind kind) {
		const StringConversionEntry &entry = string_conversion_slot(value, kind);
		return entry.kind == kind && JS_VALUE_GET_PTR(entry.string) == JS_VALUE_GET_PTR(value) &&
						JS_IsString(entry.string)
				? &entry.value
				: nullptr;
	}

	// A JavaScript string as a Godot String, StringName or NodePath, kept
	// in the cache when it is short; false when the string cannot be read.
	bool javascript_string_variant(
			JSContext *conversion_context,
			JSValueConst value,
			ArgumentKind kind,
			godot::Variant &result) {
		godot::String converted;
		std::string error;
		if (!javascript_string_value(conversion_context, value, converted, error)) {
			clear_exception(conversion_context);
			return false;
		}
		const bool cached = converted.length() <= STRING_CONVERSION_MAX_LENGTH;
		if (kind == ArgumentKind::STRING_NAME) {
			result = godot::StringName(converted);
		} else if (kind == ArgumentKind::NODE_PATH) {
			result = godot::NodePath(converted);
		} else {
			result = std::move(converted);
		}
		if (cached) {
			StringConversionEntry &entry = string_conversion_slot(value, kind);
			entry.value = result;
			JS_FreeValue(conversion_context, entry.string);
			entry.string = JS_DupValue(conversion_context, value);
			entry.kind = kind;
		}
		return true;
	}

	void clear_string_conversions(JSContext *release_context) {
		for (StringConversionEntry &entry : string_conversions) {
			JS_FreeValue(release_context, entry.string);
			entry.string = JS_UNDEFINED;
			entry.kind = ArgumentKind::UNPARSED;
			entry.value = godot::Variant();
		}
	}

	bool validate_arity(
			JSContext *call_context,
			const MethodView &method,
			int argument_count) const {
		const bool vararg = (method.flags & METHOD_VARARG) != 0;
		if (argument_count < static_cast<int>(method.required_arguments_count) ||
				(!vararg && argument_count > static_cast<int>(method.arguments_count))) {
			JS_ThrowTypeError(
					call_context,
					"%s.%s expects %u..%s argument(s); received %d",
					method.owner_name,
					method.name,
					static_cast<unsigned>(method.required_arguments_count),
					vararg ? "unbounded" : std::to_string(method.arguments_count).c_str(),
					argument_count);
			return false;
		}
		return true;
	}

	// One argument through to_variant; throws the argument TypeError on
	// failure.
	bool convert_method_argument(
			JSContext *call_context,
			const MethodView &method,
			int index,
			JSValueConst value,
			godot::Variant &result) {
		const bool declared = index < method.arguments_count;
		const std::string expected = declared ? method.argument_type(index) : "Variant";
		std::string error;
		if (to_variant(call_context, value, expected, result, error)) {
			return true;
		}
		clear_exception(call_context);
		JS_ThrowTypeError(
				call_context,
				"%s.%s argument %d ('%s') expected %s; received %s: %s",
				method.owner_name,
				method.name,
				index,
				declared ? method.argument_name(index) : "vararg",
				expected.c_str(),
				describe_value(call_context, value).c_str(),
				error.c_str());
		return false;
	}

	bool convert_method_arguments(
			JSContext *call_context,
			const MethodView &method,
			int argument_count,
			JSValueConst *arguments,
			ArgumentBuffer &converted) {
		converted.reserve(static_cast<std::size_t>(argument_count));
		for (int index = 0; index < argument_count; ++index) {
			if (fast_argument_into(
						call_context,
						arguments[index],
						argument_type(method, index),
						converted)) {
				continue;
			}
			godot::Variant value;
			if (!convert_method_argument(call_context, method, index, arguments[index], value)) {
				return false;
			}
			converted.push(std::move(value));
		}
		return true;
	}

	// Arguments as Godot reads them in a ptrcall: pointers to native values
	// (bool, int64, double, object pointer) or into Variant storage.
	struct PtrArguments {
		union PlainArgument {
			GDExtensionBool boolean;
			std::int64_t integer;
			double real;
			GDExtensionObjectPtr object;
		};
		PlainArgument plain[ArgumentBuffer::INLINE_CAPACITY];
		const void *pointers[ArgumentBuffer::INLINE_CAPACITY] = {};
		ArgumentBuffer values;

		const GDExtensionConstTypePtr *data() const {
			return reinterpret_cast<const GDExtensionConstTypePtr *>(pointers);
		}
	};

	enum class PtrPreparation {
		READY,
		// An argument is not of a plain form; nothing with side effects was
		// done, so the caller makes the Variant call (which also reports
		// conversion errors).
		NOT_PLAIN,
		// A JavaScript exception is pending (an argument error, the same as
		// the Variant call would throw).
		FAILED,
	};

	PtrPreparation prepare_ptr_arguments(
			JSContext *call_context,
			const MethodView &method,
			int argument_count,
			JSValueConst *arguments,
			PtrArguments &prepared) {
		if (argument_count > static_cast<int>(ArgumentBuffer::INLINE_CAPACITY)) {
			return PtrPreparation::NOT_PLAIN;
		}
		// First pass: only checks, so falling back has nothing to undo.
		for (int index = 0; index < argument_count; ++index) {
			const ArgumentType &type = argument_type(method, index);
			const JSValueConst value = arguments[index];
			PtrArguments::PlainArgument &plain = prepared.plain[index];
			switch (type.kind) {
				case ArgumentKind::BOOL:
					if (!JS_IsBool(value)) {
						return PtrPreparation::NOT_PLAIN;
					}
					plain.boolean = JS_VALUE_GET_BOOL(value) != 0 ? 1U : 0U;
					prepared.pointers[index] = &plain.boolean;
					break;
				case ArgumentKind::INT:
					if (!plain_integer(value, plain.integer)) {
						return PtrPreparation::NOT_PLAIN;
					}
					prepared.pointers[index] = &plain.integer;
					break;
				case ArgumentKind::FLOAT:
					if (!JS_IsNumber(value)) {
						return PtrPreparation::NOT_PLAIN;
					}
					plain.real = plain_number(value);
					prepared.pointers[index] = &plain.real;
					break;
				case ArgumentKind::OBJECT: {
					WrapperPayload *payload = nullptr;
					if (!object_argument(value, type, plain.object, payload)) {
						return PtrPreparation::NOT_PLAIN;
					}
					prepared.pointers[index] = &plain.object;
					break;
				}
				case ArgumentKind::STRING:
				case ArgumentKind::STRING_NAME:
				case ArgumentKind::NODE_PATH:
					if (!JS_IsString(value)) {
						return PtrPreparation::NOT_PLAIN;
					}
					break;
				case ArgumentKind::BUILTIN: {
					const WrapperPayload *payload = wrapper_payload(value);
					if (payload == nullptr || payload->is_object() ||
							payload->value.get_type() != type.variant_type) {
						return PtrPreparation::NOT_PLAIN;
					}
					break;
				}
				case ArgumentKind::VARIANT:
					break;
				default:
					return PtrPreparation::NOT_PLAIN;
			}
		}
		// Second pass, in argument order: values Godot reads from a Variant.
		// The buffer holds at most INLINE_CAPACITY values, so they never
		// move and the pointers into them stay valid.
		bool ran_javascript = false;
		for (int index = 0; index < argument_count; ++index) {
			const ArgumentType &type = argument_type(method, index);
			switch (type.kind) {
				case ArgumentKind::STRING:
				case ArgumentKind::STRING_NAME:
				case ArgumentKind::NODE_PATH:
				case ArgumentKind::BUILTIN:
				case ArgumentKind::VARIANT: {
					if (!fast_argument_into(call_context, arguments[index], type, prepared.values)) {
						// Converting a JavaScript object or array (not a
						// Godot wrapper) reads its properties, which can run
						// JavaScript (a getter); primitives cannot.
						ran_javascript = ran_javascript ||
								(JS_IsObject(arguments[index]) && wrapper_payload(arguments[index]) == nullptr);
						godot::Variant value;
						if (!convert_method_argument(
									call_context,
									method,
									index,
									arguments[index],
									value)) {
							return PtrPreparation::FAILED;
						}
						prepared.values.push(std::move(value));
					}
					godot::Variant &stored = prepared.values[prepared.values.size() - 1U];
					prepared.pointers[index] = type.kind == ArgumentKind::VARIANT
							? static_cast<const void *>(stored._native_ptr())
							: variant_internal_getters[type.variant_type](stored._native_ptr());
					break;
				}
				default:
					break;
			}
		}
		// JavaScript that ran in the second pass may have freed an object
		// the first pass resolved: look the objects up again.
		if (ran_javascript && !objects_still_alive(call_context, method, argument_count, arguments, prepared)) {
			return PtrPreparation::FAILED;
		}
		return PtrPreparation::READY;
	}

	bool objects_still_alive(
			JSContext *call_context,
			const MethodView &method,
			int argument_count,
			JSValueConst *arguments,
			const PtrArguments &prepared) {
		for (int index = 0; index < argument_count; ++index) {
			if (argument_type(method, index).kind != ArgumentKind::OBJECT) {
				continue;
			}
			const GDExtensionObjectPtr object = prepared.plain[index].object;
			if (object == nullptr) {
				continue;
			}
			const WrapperPayload *payload = wrapper_payload(arguments[index]);
			if (payload == nullptr ||
					godot::gdextension_interface::object_get_instance_from_id(payload->object_id) != object) {
				JS_ThrowReferenceError(
						call_context,
						"%s.%s argument %d cannot use a Godot object freed while the arguments were converted",
						method.owner_name,
						method.name,
						index);
				return false;
			}
		}
		return true;
	}

	// Calls `invoke(result_pointer)` with storage for a result of
	// `return_type` and converts the result as from_variant would.
	template <typename Invoke>
	JSValue ptrcall_result(
			JSContext *call_context,
			const MethodView &method,
			const ReturnType &return_type,
			Invoke invoke) {
		switch (return_type.kind) {
			case ReturnKind::VOID:
				invoke(nullptr);
				// The Variant call returns a nil Variant, which is null.
				return JS_NULL;
			case ReturnKind::BOOL: {
				GDExtensionBool result = 0;
				invoke(&result);
				return JS_NewBool(call_context, result != 0);
			}
			case ReturnKind::INT: {
				std::int64_t result = 0;
				invoke(&result);
				return javascript_integer(call_context, result);
			}
			case ReturnKind::FLOAT: {
				double result = 0;
				invoke(&result);
				return JS_NewFloat64(call_context, result);
			}
			case ReturnKind::STRING: {
				godot::String result;
				invoke(result._native_ptr());
				return javascript_string(call_context, result);
			}
			case ReturnKind::OBJECT: {
				GDExtensionObjectPtr result = nullptr;
				invoke(&result);
				return result == nullptr ? JS_NULL : from_variant(object_variant(result));
			}
			case ReturnKind::VARIANT: {
				godot::Variant result;
				invoke(result._native_ptr());
				return from_variant(std::move(result));
			}
			case ReturnKind::BUILTIN: {
				godot::Variant result;
				GDExtensionCallError construct_error{};
				godot::gdextension_interface::variant_construct(
						static_cast<GDExtensionVariantType>(return_type.variant_type),
						result._native_ptr(),
						nullptr,
						0,
						&construct_error);
				if (construct_error.error != GDEXTENSION_CALL_OK) {
					return JS_ThrowPlainError(
							call_context,
							"Could not prepare the result of %s.%s",
							method.owner_name,
							method.name);
				}
				invoke(variant_internal_getters[return_type.variant_type](result._native_ptr()));
				return from_variant(std::move(result));
			}
			default:
				return JS_ThrowInternalError(call_context, "Unsupported ptrcall result");
		}
	}

	// A method call through ptrcall: arguments go to Godot as pointers to
	// their native values and the result comes back the same way, without
	// Variant conversions on the Godot side. `handled` is false when an
	// argument is not of a plain form (the caller makes the Variant call).
	JSValue ptrcall_method(
			JSContext *call_context,
			JSValueConst this_value,
			const MethodView &method,
			const ReturnType &return_type,
			GDExtensionMethodBindPtr method_bind,
			int argument_count,
			JSValueConst *arguments,
			bool &handled) {
		PtrArguments prepared;
		const PtrPreparation preparation = prepare_ptr_arguments(
				call_context, method, argument_count, arguments, prepared);
		handled = preparation != PtrPreparation::NOT_PLAIN;
		if (preparation != PtrPreparation::READY) {
			return preparation == PtrPreparation::FAILED ? JS_EXCEPTION : JS_UNDEFINED;
		}
		// As in the Variant call: the receiver is checked after the
		// arguments.
		GDExtensionObjectPtr object = validated_object(call_context, this_value, method.name);
		if (object == nullptr) {
			return JS_EXCEPTION;
		}
		NativeCallScope native_call(execution_budget, method.owner_name, method.name);
		return ptrcall_result(call_context, method, return_type, [&](GDExtensionTypePtr result) {
			godot::gdextension_interface::object_method_bind_ptrcall(
					method_bind, object, prepared.data(), result);
		});
	}

	// Whether every argument and the result of a signature have a known
	// ptrcall encoding (and the Variant storage accessors exist).
	bool ptrcall_signature(const MethodView &view, ReturnType &return_type, const char *return_spelling, bool objects) {
		if (!ptrcall_available()) {
			return false;
		}
		for (int index = 0; index < static_cast<int>(view.arguments_count); ++index) {
			const ArgumentType &type = argument_type(view, index);
			if (type.kind == ArgumentKind::SLOW || type.kind == ArgumentKind::UNPARSED ||
					(!objects && type.kind == ArgumentKind::OBJECT) ||
					(type.variant_type != godot::Variant::NIL &&
							variant_internal_getters[type.variant_type] == nullptr)) {
				return false;
			}
		}
		return_type = parse_return_type(return_spelling);
		return return_type.kind != ReturnKind::NONE &&
				(objects || return_type.kind != ReturnKind::OBJECT) &&
				(return_type.kind != ReturnKind::BUILTIN ||
						variant_internal_getters[return_type.variant_type] != nullptr);
	}

	UtilityState &utility_state(std::uint32_t utility_index, const MethodView &view) {
		UtilityState &state = utility_states[utility_index];
		if (state.resolved) {
			return state;
		}
		state.resolved = true;
		const generated::BindingUtility &utility = generated::UTILITIES[utility_index];
		const generated::BindingMethod &method = generated::METHODS[utility.method_index];
		// Object arguments and results keep the generated dispatch, which
		// handles is_instance_valid and instance_from_id itself.
		if ((method.flags & METHOD_VARARG) != 0 ||
				std::strcmp(utility.name, "is_instance_valid") == 0 ||
				!ptrcall_signature(view, state.return_type, method.return_type, false)) {
			return state;
		}
		const godot::StringName name(utility.name);
		state.function = godot::gdextension_interface::variant_get_ptr_utility_function(
				name._native_ptr(),
				method.hash);
		return state;
	}

	JSValue throw_godot_call_error(
			JSContext *call_context,
			const char *owner_name,
			const char *method_name,
			const GDExtensionCallError &call_error) const {
		return JS_ThrowTypeError(
				call_context,
				"Godot call %s.%s failed: %s (code=%d, argument=%d, expected_variant_type=%d)",
				owner_name,
				method_name,
				godot_call_error_name(call_error.error),
				static_cast<int>(call_error.error),
				call_error.argument,
				call_error.expected);
	}

	JSValue call_class_method(
			JSContext *call_context,
			JSValueConst this_value,
			std::uint32_t method_index,
			int argument_count,
			JSValueConst *arguments) {
		const generated::BindingMethod &method = generated::METHODS[method_index];
		GeneratedMethodState &state = generated_method_state(method_index);
		const MethodView view = method_view(method, generated::CLASSES[method.owner_index].name);
		return invoke_class_method(
				call_context,
				this_value,
				view,
				class_godot_name(method.owner_index),
				state.method_name,
				method.hash,
				nullptr,
				&state.bind_cache,
				generated_method_ptrcall(method_index, view, state) ? &state.return_type : nullptr,
				argument_count,
				arguments);
	}

	JSValue call_dynamic_method(
			JSContext *call_context,
			JSValueConst this_value,
			DynamicMethod &method,
			int argument_count,
			JSValueConst *arguments) {
		return invoke_class_method(
				call_context,
				this_value,
				method_view(method),
				class_godot_name(method.owner),
				method.godot_name,
				method.hash,
				&method,
				class_records[method.owner].generated ? &method.bind_cache : nullptr,
				nullptr,
				argument_count,
				arguments);
	}

	// Calls a ClassDB method. `dynamic_method` is null for generated
	// methods; `bind_cache` is null when the method bind must be looked up
	// on every call (classes of other GDExtensions); `ptrcall_return` is set
	// when the method may be called with ptrcall (generated_method_ptrcall),
	// which happens when every declared argument is given.
	JSValue invoke_class_method(
			JSContext *call_context,
			JSValueConst this_value,
			const MethodView &method,
			const godot::StringName &class_name,
			const godot::StringName &method_name,
			std::uint32_t hash,
			const DynamicMethod *dynamic_method,
			MethodBindCache *bind_cache,
			const ReturnType *ptrcall_return,
			int argument_count,
			JSValueConst *arguments) {
		if (!validate_arity(call_context, method, argument_count)) {
			return JS_EXCEPTION;
		}
		if (ptrcall_return != nullptr &&
				argument_count == static_cast<int>(method.arguments_count)) {
			GDExtensionMethodBindPtr method_bind =
					method_bind_for(class_name, method_name, hash, bind_cache);
			if (method_bind != nullptr) {
				bool handled = false;
				JSValue result = ptrcall_method(
						call_context,
						this_value,
						method,
						*ptrcall_return,
						method_bind,
						argument_count,
						arguments,
						handled);
				if (handled) {
					return result;
				}
			}
		}
		ArgumentBuffer converted;
		if (!convert_method_arguments(
					call_context,
					method,
					argument_count,
					arguments,
					converted)) {
			return JS_EXCEPTION;
		}

		godot::Variant result;
		GDExtensionCallError call_error{};
		const bool is_static = (method.flags & METHOD_STATIC) != 0;
		const bool is_virtual = (method.flags & METHOD_VIRTUAL) != 0;
		NativeCallScope native_call(execution_budget, method.owner_name, method.name);
		if (is_static) {
			if (class_db_singleton == nullptr) {
				const godot::StringName class_db_name("ClassDB");
				class_db_singleton =
						godot::gdextension_interface::global_get_singleton(
								class_db_name._native_ptr());
				class_call_static_name = godot::StringName("class_call_static");
			}
			if (class_db_singleton == nullptr) {
				return JS_ThrowPlainError(
						call_context,
						"Godot ClassDB is unavailable for compatible static call %s.%s",
						method.owner_name,
						method.name);
			}
			ArgumentBuffer fallback_arguments;
			fallback_arguments.reserve(converted.size() + 2U);
			fallback_arguments.push(godot::Variant(class_name));
			fallback_arguments.push(godot::Variant(method_name));
			for (std::size_t index = 0; index < converted.size(); ++index) {
				fallback_arguments.push(std::move(converted[index]));
			}
			godot::Variant class_db = object_variant(class_db_singleton);
			class_db.callp(
					class_call_static_name,
					fallback_arguments.mutable_pointers(),
					static_cast<int>(fallback_arguments.size()),
					result,
					call_error);
		} else {
			GDExtensionObjectPtr object =
					validated_object(call_context, this_value, method.name);
			if (object == nullptr) {
				return JS_EXCEPTION;
			}
			GDExtensionMethodBindPtr method_bind = nullptr;
			if (!is_virtual && (dynamic_method == nullptr || dynamic_method->has_hash)) {
				method_bind = method_bind_for(class_name, method_name, hash, bind_cache);
			}
			if (method_bind != nullptr) {
				godot::gdextension_interface::object_method_bind_call(
						method_bind,
						object,
						reinterpret_cast<const GDExtensionConstVariantPtr *>(converted.pointers()),
						static_cast<GDExtensionInt>(converted.size()),
						result._native_ptr(),
						&call_error);
			} else {
				WrapperPayload *payload = wrapper_payload(this_value);
				// A reflected method without a hash is called by name. The
				// scope makes a JavaScript override of the same method on
				// this object step aside, so `super.method()` reaches the
				// ClassDB method instead of the override.
				std::optional<NativeDispatchScope> native_dispatch;
				if (dynamic_method != nullptr && !is_virtual) {
					native_dispatch.emplace(payload->object_id, method_name);
				}
				payload->value.callp(
						method_name,
						converted.mutable_pointers(),
						static_cast<int>(converted.size()),
						result,
						call_error);
			}
		}
		if (call_error.error != GDEXTENSION_CALL_OK) {
			return throw_godot_call_error(
					call_context,
					method.owner_name,
					method.name,
					call_error);
		}
		return from_variant(std::move(result));
	}

	JSValue call_builtin_method(
			JSContext *call_context,
			JSValueConst this_value,
			std::uint32_t method_index,
			int argument_count,
			JSValueConst *arguments) {
		const generated::BindingMethod &method = generated::METHODS[method_index];
		const generated::BindingBuiltin &owner = generated::BUILTINS[method.owner_index];
		const char *owner_name = owner.name;
		const MethodView view = method_view(method, owner_name);
		if (!validate_arity(call_context, view, argument_count)) {
			return JS_EXCEPTION;
		}
		ArgumentBuffer converted;
		if (!convert_method_arguments(
					call_context,
					view,
					argument_count,
					arguments,
					converted)) {
			return JS_EXCEPTION;
		}
		const godot::StringName &method_name = generated_method_state(method_index).method_name;
		godot::Variant result;
		GDExtensionCallError call_error{};
		WrapperPayload *payload = nullptr;
		NativeCallScope native_call(execution_budget, owner_name, method.name);
		if ((method.flags & METHOD_STATIC) != 0) {
			godot::Variant::callp_static(
					static_cast<godot::Variant::Type>(owner.variant_type),
					method_name,
					converted.mutable_pointers(),
					static_cast<int>(converted.size()),
					result,
					call_error);
		} else {
			payload = wrapper_payload(this_value);
			if (payload == nullptr || payload->builtin_index != method.owner_index) {
				return JS_ThrowTypeError(
						call_context,
						"%s.%s requires a %s receiver; received %s",
						owner.name,
						method.name,
						owner.name,
						describe_value(call_context, this_value).c_str());
			}
			payload->value.callp(
					method_name,
					converted.mutable_pointers(),
					static_cast<int>(converted.size()),
					result,
					call_error);
		}
		if (call_error.error != GDEXTENSION_CALL_OK) {
			return throw_godot_call_error(
					call_context,
					owner_name,
					method.name,
					call_error);
		}
		if (payload != nullptr &&
				payload->value.get_type() == godot::Variant::SIGNAL &&
				!converted.empty() &&
				converted[0].get_type() == godot::Variant::CALLABLE) {
			const godot::Signal signal = payload->value;
			const godot::Callable callable = converted[0];
			if (std::strcmp(method.name, "connect") == 0 &&
					result.get_type() == godot::Variant::INT &&
					static_cast<std::int64_t>(result) == godot::OK) {
				track_signal_connection(signal, callable);
			} else if (std::strcmp(method.name, "disconnect") == 0) {
				const auto connection = std::find_if(
						signal_connections.begin(),
						signal_connections.end(),
						[&](const SignalConnection &entry) {
							return entry.signal == signal && entry.callable == callable;
						});
				if (connection != signal_connections.end()) {
					signal_connections.erase(connection);
				}
			}
		}
		maybe_prune_signal_connections(
				payload != nullptr && payload->value.get_type() == godot::Variant::SIGNAL);
		return from_variant(std::move(result));
	}

	void track_signal_connection(
			const godot::Signal &signal,
			const godot::Callable &callable) {
		// An object and a method name hold no JavaScript value: as in Godot,
		// such a connection lasts as long as its objects do, also when the
		// scripts are loaded again.
		if (callable.is_standard()) {
			return;
		}
		signal_connections.push_back({
			signal,
			callable,
			static_cast<std::uint64_t>(signal.get_object_id()),
		});
		const auto *custom =
				dynamic_cast<const JavaScriptCallable *>(callable.get_custom());
		if (custom != nullptr && custom->root != nullptr) {
			(signal.get_name() == timeout_signal_name ? custom->root->on_timer
													  : custom->root->on_other_signal) = true;
		}
	}

	// Pruning asks Godot about every tracked connection, so it runs after
	// Signal methods and otherwise only once the list has doubled since the
	// last pruning (not on every builtin method call).
	void maybe_prune_signal_connections(bool signal_method) {
		if (!signal_method && signal_connections.size() < signal_connections_prune_size) {
			return;
		}
		prune_signal_connections();
		signal_connections_prune_size =
				std::max<std::size_t>(64U, signal_connections.size() * 2U);
	}

	void prune_signal_connections() {
		signal_connections.erase(
				std::remove_if(
						signal_connections.begin(),
						signal_connections.end(),
						[](const SignalConnection &entry) {
							return entry.owner_id == 0 ||
									godot::gdextension_interface::object_get_instance_from_id(
											entry.owner_id) == nullptr ||
									entry.signal.is_null() ||
									!entry.signal.is_connected(entry.callable);
						}),
				signal_connections.end());
	}

	void disconnect_signal_connections() noexcept {
		for (SignalConnection &entry : signal_connections) {
			if (entry.owner_id != 0 &&
					godot::gdextension_interface::object_get_instance_from_id(
							entry.owner_id) != nullptr &&
					!entry.signal.is_null() &&
					entry.signal.is_connected(entry.callable)) {
				entry.signal.disconnect(entry.callable);
			}
		}
		signal_connections.clear();
	}

	JSValue call_utility(
			JSContext *call_context,
			std::uint32_t utility_index,
			int argument_count,
			JSValueConst *arguments) {
		if (utility_index >= generated::UTILITIES_COUNT) {
			return JS_ThrowInternalError(call_context, "Generated utility index is invalid");
		}
		const generated::BindingUtility &utility = generated::UTILITIES[utility_index];
		const MethodView method =
				method_view(generated::METHODS[utility.method_index], "godot");
		if (!validate_arity(call_context, method, argument_count)) {
			return JS_EXCEPTION;
		}
		if (std::strcmp(utility.name, "is_instance_valid") == 0 &&
				argument_count == 1) {
			WrapperPayload *payload = wrapper_payload(arguments[0]);
			if (payload != nullptr && payload->is_object()) {
				return JS_NewBool(
						call_context,
						godot::gdextension_interface::object_get_instance_from_id(
								payload->object_id) != nullptr);
			}
		}
		const UtilityState &state = utility_state(utility_index, method);
		if (state.function != nullptr &&
				argument_count == static_cast<int>(method.arguments_count)) {
			PtrArguments prepared;
			const PtrPreparation preparation = prepare_ptr_arguments(
					call_context, method, argument_count, arguments, prepared);
			if (preparation == PtrPreparation::FAILED) {
				return JS_EXCEPTION;
			}
			if (preparation == PtrPreparation::READY) {
				return ptrcall_result(call_context, method, state.return_type, [&](GDExtensionTypePtr result) {
					NativeCallScope native_call(execution_budget, "godot", utility.name);
					state.function(result, prepared.data(), argument_count);
				});
			}
		}
		ArgumentBuffer converted;
		if (!convert_method_arguments(
					call_context,
					method,
					argument_count,
					arguments,
					converted)) {
			return JS_EXCEPTION;
		}
		generated::UtilityCallResult result = [&] {
			NativeCallScope native_call(execution_budget, "godot", utility.name);
			return generated::call_utility(utility_index, converted.data(), converted.size());
		}();
		if (!result.ok) {
			return JS_ThrowTypeError(
					call_context,
					"Godot utility godot.%s failed: %s",
					utility.name,
					result.error.c_str());
		}
		return from_variant(std::move(result.value));
	}

	static bool function_data_index(
			JSContext *call_context,
			JSValueConst *function_data,
			std::uint32_t &index) {
		std::int32_t converted = 0;
		if (JS_ToInt32(call_context, &converted, function_data[0]) < 0 || converted < 0) {
			return false;
		}
		index = static_cast<std::uint32_t>(converted);
		return true;
	}

	static JSValue js_method(
			JSContext *call_context,
			JSValueConst this_value,
			int argument_count,
			JSValueConst *arguments,
			int,
			JSValueConst *function_data) {
		Impl *binding = from_context(call_context);
		std::uint32_t method_index = 0;
		if (binding == nullptr ||
				!function_data_index(call_context, function_data, method_index) ||
				method_index >= generated::METHODS_COUNT) {
			return JS_ThrowInternalError(call_context, "Generated Godot method state is unavailable");
		}
		const generated::BindingMethod &method = generated::METHODS[method_index];
		if (method.owner_kind == generated::BindingOwnerKind::CLASS) {
			return binding->call_class_method(
					call_context,
					this_value,
					method_index,
					argument_count,
					arguments);
		}
		if (method.owner_kind == generated::BindingOwnerKind::BUILTIN) {
			return binding->call_builtin_method(
					call_context,
					this_value,
					method_index,
					argument_count,
					arguments);
		}
		return JS_ThrowInternalError(call_context, "Utility method used the wrong callback");
	}

	static JSValue js_utility(
			JSContext *call_context,
			JSValueConst,
			int argument_count,
			JSValueConst *arguments,
			int,
			JSValueConst *function_data) {
		Impl *binding = from_context(call_context);
		std::uint32_t utility_index = 0;
		if (binding == nullptr ||
				!function_data_index(call_context, function_data, utility_index)) {
			return JS_ThrowInternalError(call_context, "Generated Godot utility state is unavailable");
		}
		return binding->call_utility(
				call_context,
				utility_index,
				argument_count,
				arguments);
	}

	static std::uint32_t constructor_class_index(JSValueConst constructor, JSClassID class_id) {
		const auto encoded = reinterpret_cast<std::uintptr_t>(
				JS_GetOpaque(constructor, class_id));
		return encoded == 0U ? NO_INDEX : static_cast<std::uint32_t>(encoded - 1U);
	}

	// [[Call]] and [[Construct]] of Godot class constructors. With `new`,
	// `this_value` is new.target.
	static JSValue js_class_call(
			JSContext *call_context,
			JSValueConst function_object,
			JSValueConst this_value,
			int argument_count,
			JSValueConst *,
			int) {
		Impl *binding = from_context(call_context);
		if (binding == nullptr) {
			return JS_ThrowInternalError(call_context, "Godot class state is unavailable");
		}
		const std::uint32_t class_index =
				constructor_class_index(function_object, binding->constructor_class_id);
		if (class_index >= binding->class_records.size()) {
			return JS_ThrowInternalError(call_context, "Godot class state is unavailable");
		}
		if (!binding->ensure_class_ready(class_index)) {
			return JS_EXCEPTION;
		}
		const ClassRecord &record = binding->class_records[class_index];
		const char *class_name = record.name.c_str();
		if (!record.instantiable) {
			return JS_ThrowTypeError(
					call_context,
					"Godot class %s is not instantiable",
					class_name);
		}
		if (argument_count != 0) {
			return JS_ThrowTypeError(
					call_context,
					"Godot class %s constructor expects 0 arguments; received %d",
					class_name,
					argument_count);
		}
		const JSValueConst new_target = this_value;
		ScopedJSValue prototype(
				call_context,
				JS_IsObject(new_target)
						? JS_GetPropertyStr(call_context, new_target, "prototype")
						: JS_UNDEFINED);
		if (JS_IsException(prototype.get())) {
			return JS_EXCEPTION;
		}

		GDExtensionObjectPtr owner = nullptr;
		godot::Variant object_value;
		bool owns_constructed_object = false;
		if (binding->pending_script_owner != nullptr &&
				!binding->pending_script_owner_consumed) {
			owner = binding->pending_script_owner;
			if (!binding->object_is_class(owner, class_name)) {
				return JS_ThrowTypeError(
						call_context,
						"JavaScript script base %s is incompatible with its attached Godot object",
						class_name);
			}
			binding->pending_script_owner_consumed = true;
			object_value = object_variant(owner);
		} else {
			std::string error;
			NativeCallScope native_call(binding->execution_budget, class_name, "new");
			if (!binding->instantiate_class(class_name, object_value, error)) {
				return JS_ThrowPlainError(call_context, "%s", error.c_str());
			}
			const std::uint64_t object_id =
					godot::gdextension_interface::variant_get_object_instance_id(
							object_value._native_ptr());
			owner = godot::gdextension_interface::object_get_instance_from_id(
					object_id);
			owns_constructed_object = owner != nullptr;
		}
		if (owner == nullptr) {
			return JS_ThrowPlainError(
					call_context,
					"Godot ClassDB could not construct %s",
					class_name);
		}
		JSValue wrapper = binding->wrap_object(object_value, prototype.get());
		if (JS_IsException(wrapper) && owns_constructed_object && !record.refcounted) {
			godot::gdextension_interface::object_destroy(owner);
		}
		return wrapper;
	}

	// Godot class constructors fill their ClassDB members on the first
	// lookup of a property they do not have yet (a static method or
	// constant of a reflected class, or one that the running engine adds to
	// a generated class), so the members exist before any instance does.
	static int constructor_get_own_property(
			JSContext *call_context,
			JSPropertyDescriptor *descriptor,
			JSValueConst object,
			JSAtom property) {
		Impl *binding = from_context(call_context);
		if (binding == nullptr) {
			return 0;
		}
		const std::uint32_t class_index =
				constructor_class_index(object, binding->constructor_class_id);
		if (class_index >= binding->class_members_ready.size() ||
				binding->class_members_ready[class_index] != 0U) {
			return 0;
		}
		if (!binding->ensure_class_ready(class_index)) {
			return -1;
		}
		return JS_GetOwnProperty(call_context, descriptor, object, property);
	}

	JSValue construct_script_instance(
			JSValueConst script_class,
			GDExtensionObjectPtr owner,
			std::uint64_t owner_id) {
		if (context == nullptr) {
			return JS_EXCEPTION;
		}
		if (owner == nullptr || owner_id == 0) {
			return JS_ThrowInternalError(context, "JavaScript script construction has no live owner");
		}
		if (!JS_IsConstructor(context, script_class)) {
			return JS_ThrowTypeError(context, "JavaScript script default export must be a class constructor");
		}
		if (pending_script_owner != nullptr) {
			return JS_ThrowInternalError(context, "JavaScript script construction is already active");
		}
		pending_script_owner = owner;
		pending_script_owner_consumed = false;
		JSValue instance = JS_CallConstructor(context, script_class, 0, nullptr);
		const bool consumed = pending_script_owner_consumed;
		pending_script_owner = nullptr;
		pending_script_owner_consumed = false;
		if (JS_IsException(instance)) {
			return instance;
		}
		if (!consumed) {
			JS_FreeValue(context, instance);
			return JS_ThrowTypeError(
					context,
					"JavaScript script class did not initialize a Godot base class");
		}
		WrapperPayload *payload = wrapper_payload(instance);
		if (payload == nullptr || !payload->is_object() ||
				payload->object_id != owner_id) {
			JS_FreeValue(context, instance);
			return JS_ThrowTypeError(
					context,
					"JavaScript script constructor returned an object other than its attached Godot owner");
		}
		return instance;
	}

	bool script_base_class(
			JSValueConst script_class,
			std::string &base_class,
			std::string &error) {
		base_class.clear();
		if (context == nullptr || !JS_IsConstructor(context, script_class)) {
			error = "default export must be a JavaScript class extending a Godot class";
			return false;
		}
		ScopedJSValue prototype(
				context,
				JS_GetPropertyStr(context, script_class, "prototype"));
		if (JS_IsException(prototype.get())) {
			error = exception_text(context);
			return false;
		}
		while (JS_IsObject(prototype.get())) {
			const std::optional<std::uint32_t> class_index =
					class_index_for_prototype(prototype.get());
			if (class_index.has_value()) {
				base_class = class_records[*class_index].name;
				return true;
			}
			ScopedJSValue parent(context, JS_GetPrototype(context, prototype.get()));
			if (JS_IsException(parent.get())) {
				error = exception_text(context);
				return false;
			}
			prototype = std::move(parent);
		}
		error = "default export does not extend a Godot class";
		return false;
	}

	std::optional<std::uint32_t> class_index_for_prototype(JSValueConst value) const {
		if (!JS_IsObject(value)) {
			return std::nullopt;
		}
		const auto found = class_index_by_prototype.find(JS_VALUE_GET_PTR(value));
		if (found == class_index_by_prototype.end()) {
			return std::nullopt;
		}
		return found->second;
	}

	bool is_godot_class_prototype(JSValueConst value) const {
		return context != nullptr && class_index_for_prototype(value).has_value();
	}

	// Why `new Callable(object, method)` cannot work; empty when it can. As in
	// Godot, the object does not need to have the method yet.
	std::string callable_method_error(
			JSContext *call_context,
			JSValueConst object,
			JSValueConst method) {
		godot::Variant converted;
		std::string error;
		// to_variant takes both for a null object.
		if (JS_IsNull(object) || JS_IsUndefined(object) ||
				!to_variant(call_context, object, "Object", converted, error)) {
			clear_exception(call_context);
			return "Callable constructor argument 0 ('object') expected a Godot object; received " +
					describe_value(call_context, object) +
					(error.empty() ? "" : ": " + error);
		}
		if (JS_IsFunction(call_context, method)) {
			return "Callable constructor argument 1 ('method') expected a method name; "
				   "use Callable.create(target, function) for a function";
		}
		if (!to_variant(call_context, method, "StringName", converted, error)) {
			clear_exception(call_context);
			return "Callable constructor argument 1 ('method') expected a method name; received " +
					describe_value(call_context, method) + ": " + error;
		}
		if (static_cast<godot::StringName>(converted).is_empty()) {
			return "Callable constructor argument 1 ('method') must not be empty";
		}
		return {};
	}

	static JSValue js_builtin_constructor(
			JSContext *call_context,
			JSValueConst,
			int argument_count,
			JSValueConst *arguments,
			int,
			JSValueConst *function_data) {
		Impl *binding = from_context(call_context);
		std::uint32_t builtin_index = 0;
		if (binding == nullptr ||
				!function_data_index(call_context, function_data, builtin_index) ||
				builtin_index >= generated::BUILTINS_COUNT) {
			return JS_ThrowInternalError(call_context, "Generated Godot builtin state is unavailable");
		}
		const generated::BindingBuiltin &builtin = generated::BUILTINS[builtin_index];

		if (std::strcmp(builtin.name, "Array") == 0 && argument_count == 1 &&
				(JS_IsArray(arguments[0]) || JS_GetTypedArrayType(arguments[0]) >= 0)) {
			godot::Array converted;
			std::string error;
			if (!binding->convert_javascript_array(
						call_context,
						arguments[0],
						converted,
						error,
						0)) {
				binding->clear_exception(call_context);
				return JS_ThrowTypeError(
						call_context,
						"Array constructor conversion failed: %s",
						error.c_str());
			}
			return binding->from_variant(godot::Variant(converted));
		}
		if (std::strcmp(builtin.name, "PackedByteArray") == 0 &&
				argument_count == 1 && JS_IsArrayBuffer(arguments[0])) {
			godot::PackedByteArray converted;
			std::string error;
			if (!binding->convert_javascript_array_buffer(
						call_context,
						arguments[0],
						converted,
						error)) {
				binding->clear_exception(call_context);
				return JS_ThrowTypeError(
						call_context,
						"PackedByteArray constructor conversion failed: %s",
						error.c_str());
			}
			return binding->from_variant(godot::Variant(converted));
		}
		if (std::strcmp(builtin.name, "Dictionary") == 0 && argument_count == 1 &&
				JS_IsObject(arguments[0]) && !JS_IsArray(arguments[0]) &&
				binding->wrapper_payload(arguments[0]) == nullptr) {
			godot::Dictionary converted;
			std::string error;
			if (!binding->convert_javascript_dictionary(
						call_context,
						arguments[0],
						converted,
						error,
						0)) {
				binding->clear_exception(call_context);
				return JS_ThrowTypeError(
						call_context,
						"Dictionary constructor conversion failed: %s",
						error.c_str());
			}
			return binding->from_variant(godot::Variant(converted));
		}

		if (std::strcmp(builtin.name, "Callable") == 0 && argument_count == 1) {
			godot::Variant callable;
			std::string error;
			if (!binding->javascript_callable(
						call_context,
						arguments[0],
						callable,
						error)) {
				binding->clear_exception(call_context);
				return JS_ThrowTypeError(
						call_context,
						"Callable constructor expected a Callable or function: %s",
						error.c_str());
			}
			return binding->from_variant(callable);
		}
		if (std::strcmp(builtin.name, "Callable") == 0 && argument_count == 2) {
			// Godot only logs these mistakes and makes a Callable that never
			// works.
			const std::string error =
					binding->callable_method_error(call_context, arguments[0], arguments[1]);
			if (!error.empty()) {
				return JS_ThrowTypeError(call_context, "%s", error.c_str());
			}
		}

		const generated::BindingConstructor *matched = nullptr;
		std::vector<godot::Variant> converted;
		std::string first_conversion_error;
		bool accepted_arity = false;
		for (int match_pass = 0; match_pass < 2 && matched == nullptr; ++match_pass) {
			for (std::uint32_t offset = 0; offset < builtin.constructors_count; ++offset) {
				const generated::BindingConstructor &candidate =
						generated::CONSTRUCTORS[builtin.constructors_offset + offset];
				const bool exact_arity =
						candidate.arguments_count == static_cast<std::uint16_t>(argument_count);
				if ((match_pass == 0) != exact_arity ||
						argument_count < candidate.required_arguments_count ||
						argument_count > candidate.arguments_count) {
					continue;
				}
				accepted_arity = true;
				std::vector<godot::Variant> candidate_arguments;
				candidate_arguments.reserve(static_cast<std::size_t>(argument_count));
				bool conversion_ok = true;
				for (int index = 0; index < argument_count; ++index) {
					const std::uint32_t argument_index = candidate.arguments_offset + index;
					const generated::BindingArgument &argument = generated::ARGUMENTS[argument_index];
					godot::Variant converted_argument;
					std::string error;
					if (!binding->fast_argument_variant(
								call_context,
								arguments[index],
								binding->generated_argument_type(argument_index),
								converted_argument) &&
							!binding->to_variant(
									call_context,
									arguments[index],
									argument.type,
									converted_argument,
									error)) {
						binding->clear_exception(call_context);
						if (first_conversion_error.empty()) {
							first_conversion_error =
									"argument " + std::to_string(index) + " ('" +
									argument.name + "') expected " + argument.type +
									"; received " +
									binding->describe_value(call_context, arguments[index]) +
									": " + error;
						}
						conversion_ok = false;
						break;
					}
					candidate_arguments.push_back(std::move(converted_argument));
				}
				if (conversion_ok) {
					matched = &candidate;
					converted = std::move(candidate_arguments);
					break;
				}
			}
		}
		if (!accepted_arity) {
			return JS_ThrowTypeError(
					call_context,
					"%s constructor has no overload accepting %d argument(s)",
					builtin.name,
					argument_count);
		}
		if (matched == nullptr) {
			return JS_ThrowTypeError(
					call_context,
					"%s constructor arguments did not match any overload: %s",
					builtin.name,
					first_conversion_error.c_str());
		}
		godot::Variant result;
		std::string construct_error;
		const godot::Variant::Type target_type =
				static_cast<godot::Variant::Type>(builtin.variant_type);
		if (converted.size() == 1 && converted[0].get_type() == target_type) {
			result = converted[0];
		} else if (!binding->construct_variant(
						   target_type,
						   converted,
						   result,
						   construct_error)) {
			return JS_ThrowTypeError(
					call_context,
					"%s constructor failed: %s",
					builtin.name,
					construct_error.c_str());
		}
		return binding->from_variant(result);
	}

	JSValue get_object_property(
			JSContext *call_context,
			JSValueConst this_value,
			const char *owner_name,
			const char *name,
			const godot::StringName &godot_name,
			const char *type) {
		WrapperPayload *payload = wrapper_payload(this_value);
		GDExtensionObjectPtr object = validated_object(call_context, this_value, name);
		if (payload == nullptr || object == nullptr) {
			return JS_EXCEPTION;
		}
		bool valid = false;
		NativeCallScope native_call(execution_budget, owner_name, name);
		godot::Variant result = payload->value.get_named(godot_name, valid);
		if (!valid) {
			return JS_ThrowTypeError(
					call_context,
					"Godot property %s.%s could not be read (expected %s)",
					owner_name,
					name,
					type);
		}
		return from_variant(std::move(result));
	}

	std::string generated_property_value_type(const char *type) {
		if (!is_property_type_hint(type)) {
			return type;
		}
		auto found = property_value_types.find(type);
		if (found == property_value_types.end()) {
			found = property_value_types.emplace(type, property_value_type(type)).first;
		}
		return found->second;
	}

	JSValue set_object_property(
			JSContext *call_context,
			JSValueConst this_value,
			JSValueConst value,
			const char *owner_name,
			const char *name,
			const godot::StringName &godot_name,
			const std::string &type,
			const ArgumentType *value_kind = nullptr) {
		WrapperPayload *payload = wrapper_payload(this_value);
		GDExtensionObjectPtr object = validated_object(call_context, this_value, name);
		if (payload == nullptr || object == nullptr) {
			return JS_EXCEPTION;
		}
		godot::Variant converted;
		std::string error;
		if ((value_kind == nullptr ||
					!fast_argument_variant(call_context, value, *value_kind, converted)) &&
				!to_variant(call_context, value, type, converted, error)) {
			clear_exception(call_context);
			return JS_ThrowTypeError(
					call_context,
					"Godot property %s.%s expected %s; received %s: %s",
					owner_name,
					name,
					type.c_str(),
					describe_value(call_context, value).c_str(),
					error.c_str());
		}
		bool valid = false;
		NativeCallScope native_call(execution_budget, owner_name, name);
		payload->value.set_named(godot_name, converted, valid);
		if (!valid) {
			return JS_ThrowTypeError(
					call_context,
					"Godot property %s.%s rejected the assigned %s value",
					owner_name,
					name,
					type.c_str());
		}
		return JS_UNDEFINED;
	}

	JSValue object_signal(
			JSContext *call_context,
			JSValueConst this_value,
			const char *owner_name,
			const char *name) {
		GDExtensionObjectPtr object = validated_object(call_context, this_value, name);
		if (object == nullptr) {
			return JS_EXCEPTION;
		}
		WrapperPayload *payload = wrapper_payload(this_value);
		godot::Variant signal_value;
		std::string error;
		if (payload == nullptr ||
				!construct_variant(
						godot::Variant::SIGNAL,
						{ payload->value, godot::StringName(name) },
						signal_value,
						error)) {
			return JS_ThrowPlainError(
					call_context,
					"Could not construct Godot signal %s.%s: %s",
					owner_name,
					name,
					error.c_str());
		}
		return from_variant(signal_value);
	}

	static JSValue js_property_getter(
			JSContext *call_context,
			JSValueConst this_value,
			int,
			JSValueConst *,
			int,
			JSValueConst *function_data) {
		Impl *binding = from_context(call_context);
		std::uint32_t property_index = 0;
		if (binding == nullptr ||
				!function_data_index(call_context, function_data, property_index) ||
				property_index >= generated::PROPERTIES_COUNT) {
			return JS_ThrowInternalError(call_context, "Generated Godot property state is unavailable");
		}
		const generated::BindingProperty &property = generated::PROPERTIES[property_index];
		return binding->get_object_property(
				call_context,
				this_value,
				generated::CLASSES[property.owner_index].name,
				property.name,
				binding->generated_property_state(property_index).name,
				property.type);
	}

	static JSValue js_property_setter(
			JSContext *call_context,
			JSValueConst this_value,
			int argument_count,
			JSValueConst *arguments,
			int,
			JSValueConst *function_data) {
		Impl *binding = from_context(call_context);
		std::uint32_t property_index = 0;
		if (binding == nullptr || argument_count < 1 ||
				!function_data_index(call_context, function_data, property_index) ||
				property_index >= generated::PROPERTIES_COUNT) {
			return JS_ThrowInternalError(call_context, "Generated Godot property state is unavailable");
		}
		const generated::BindingProperty &property = generated::PROPERTIES[property_index];
		const GeneratedPropertyState &state = binding->generated_property_state(property_index);
		return binding->set_object_property(
				call_context,
				this_value,
				arguments[0],
				generated::CLASSES[property.owner_index].name,
				property.name,
				state.name,
				state.value_type,
				&state.value_kind);
	}

	static JSValue js_dynamic_method(
			JSContext *call_context,
			JSValueConst this_value,
			int argument_count,
			JSValueConst *arguments,
			int,
			JSValueConst *function_data) {
		Impl *binding = from_context(call_context);
		std::uint32_t method_index = 0;
		if (binding == nullptr ||
				!function_data_index(call_context, function_data, method_index) ||
				method_index >= binding->dynamic_methods.size()) {
			return JS_ThrowInternalError(call_context, "Reflected Godot method state is unavailable");
		}
		return binding->call_dynamic_method(
				call_context,
				this_value,
				binding->dynamic_methods[method_index],
				argument_count,
				arguments);
	}

	static JSValue js_dynamic_property_getter(
			JSContext *call_context,
			JSValueConst this_value,
			int,
			JSValueConst *,
			int,
			JSValueConst *function_data) {
		Impl *binding = from_context(call_context);
		std::uint32_t property_index = 0;
		if (binding == nullptr ||
				!function_data_index(call_context, function_data, property_index) ||
				property_index >= binding->dynamic_properties.size()) {
			return JS_ThrowInternalError(call_context, "Reflected Godot property state is unavailable");
		}
		const DynamicProperty &property = binding->dynamic_properties[property_index];
		return binding->get_object_property(
				call_context,
				this_value,
				binding->class_records[property.owner].name.c_str(),
				property.name.c_str(),
				property.godot_name,
				property.type.c_str());
	}

	static JSValue js_dynamic_property_setter(
			JSContext *call_context,
			JSValueConst this_value,
			int argument_count,
			JSValueConst *arguments,
			int,
			JSValueConst *function_data) {
		Impl *binding = from_context(call_context);
		std::uint32_t property_index = 0;
		if (binding == nullptr || argument_count < 1 ||
				!function_data_index(call_context, function_data, property_index) ||
				property_index >= binding->dynamic_properties.size()) {
			return JS_ThrowInternalError(call_context, "Reflected Godot property state is unavailable");
		}
		const DynamicProperty &property = binding->dynamic_properties[property_index];
		return binding->set_object_property(
				call_context,
				this_value,
				arguments[0],
				binding->class_records[property.owner].name.c_str(),
				property.name.c_str(),
				property.godot_name,
				property.type);
	}

	static JSValue js_dynamic_signal_getter(
			JSContext *call_context,
			JSValueConst this_value,
			int,
			JSValueConst *,
			int,
			JSValueConst *function_data) {
		Impl *binding = from_context(call_context);
		std::uint32_t signal_index = 0;
		if (binding == nullptr ||
				!function_data_index(call_context, function_data, signal_index) ||
				signal_index >= binding->dynamic_signals.size()) {
			return JS_ThrowInternalError(call_context, "Reflected Godot signal state is unavailable");
		}
		const DynamicSignal &signal = binding->dynamic_signals[signal_index];
		return binding->object_signal(
				call_context,
				this_value,
				binding->class_records[signal.owner].name.c_str(),
				signal.name.c_str());
	}

	static JSValue js_builtin_member_getter(
			JSContext *call_context,
			JSValueConst this_value,
			int,
			JSValueConst *,
			int,
			JSValueConst *function_data) {
		Impl *binding = from_context(call_context);
		std::uint32_t member_index = 0;
		if (binding == nullptr ||
				!function_data_index(call_context, function_data, member_index) ||
				member_index >= generated::BUILTIN_MEMBERS_COUNT) {
			return JS_ThrowInternalError(call_context, "Generated builtin member state is unavailable");
		}
		const generated::BindingBuiltinMember &member =
				generated::BUILTIN_MEMBERS[member_index];
		WrapperPayload *payload = binding->wrapper_payload(this_value);
		if (payload == nullptr || payload->builtin_index != member.owner_index) {
			return JS_ThrowTypeError(
					call_context,
					"Godot builtin member %s.%s requires a %s receiver",
					generated::BUILTINS[member.owner_index].name,
					member.name,
					generated::BUILTINS[member.owner_index].name);
		}
		bool valid = false;
		godot::Variant result = payload->value.get_named(
				binding->builtin_member_name(member_index),
				valid);
		if (!valid) {
			return JS_ThrowTypeError(
					call_context,
					"Godot builtin member %s.%s could not be read",
					generated::BUILTINS[member.owner_index].name,
					member.name);
		}
		return binding->from_variant(std::move(result));
	}

	static JSValue js_builtin_member_setter(
			JSContext *call_context,
			JSValueConst this_value,
			int argument_count,
			JSValueConst *arguments,
			int,
			JSValueConst *function_data) {
		Impl *binding = from_context(call_context);
		std::uint32_t member_index = 0;
		if (binding == nullptr || argument_count < 1 ||
				!function_data_index(call_context, function_data, member_index) ||
				member_index >= generated::BUILTIN_MEMBERS_COUNT) {
			return JS_ThrowInternalError(call_context, "Generated builtin member state is unavailable");
		}
		const generated::BindingBuiltinMember &member =
				generated::BUILTIN_MEMBERS[member_index];
		WrapperPayload *payload = binding->wrapper_payload(this_value);
		if (payload == nullptr || payload->builtin_index != member.owner_index) {
			return JS_ThrowTypeError(
					call_context,
					"Godot builtin member %s.%s requires a %s receiver",
					generated::BUILTINS[member.owner_index].name,
					member.name,
					generated::BUILTINS[member.owner_index].name);
		}
		godot::Variant converted;
		std::string error;
		if (!binding->to_variant(
					call_context,
					arguments[0],
					member.type,
					converted,
					error)) {
			binding->clear_exception(call_context);
			return JS_ThrowTypeError(
					call_context,
					"Godot builtin member %s.%s expected %s; received %s: %s",
					generated::BUILTINS[member.owner_index].name,
					member.name,
					member.type,
					binding->describe_value(call_context, arguments[0]).c_str(),
					error.c_str());
		}
		bool valid = false;
		payload->value.set_named(binding->builtin_member_name(member_index), converted, valid);
		if (!valid) {
			return JS_ThrowTypeError(
					call_context,
					"Godot builtin member %s.%s is read-only or rejected the value",
					generated::BUILTINS[member.owner_index].name,
					member.name);
		}
		return JS_UNDEFINED;
	}

	static bool atom_index(
			JSContext *call_context,
			JSAtom atom,
			std::uint32_t &index) {
		std::size_t length = 0;
		const char *characters = JS_AtomToCStringLen(call_context, &length, atom);
		if (characters == nullptr) {
			return false;
		}
		if (length == 0) {
			JS_FreeCString(call_context, characters);
			return false;
		}
		std::uint64_t converted = 0;
		for (std::size_t offset = 0; offset < length; ++offset) {
			if (characters[offset] < '0' || characters[offset] > '9') {
				JS_FreeCString(call_context, characters);
				return false;
			}
			const std::uint64_t digit =
					static_cast<std::uint64_t>(characters[offset] - '0');
			if (converted >
					(std::numeric_limits<std::uint32_t>::max() - digit) / 10U) {
				JS_FreeCString(call_context, characters);
				return false;
			}
			converted = converted * 10U + digit;
		}
		JS_FreeCString(call_context, characters);
		index = static_cast<std::uint32_t>(converted);
		return true;
	}

	static std::optional<std::string> atom_string(
			JSContext *call_context,
			JSAtom atom) {
		std::size_t length = 0;
		const char *characters = JS_AtomToCStringLen(call_context, &length, atom);
		if (characters == nullptr) {
			return std::nullopt;
		}
		std::string result(characters, length);
		JS_FreeCString(call_context, characters);
		return result;
	}

	static int variant_get_own_property(
			JSContext *call_context,
			JSPropertyDescriptor *descriptor,
			JSValueConst object,
			JSAtom property) {
		Impl *binding = from_context(call_context);
		WrapperPayload *payload = binding == nullptr
				? nullptr
				: binding->wrapper_payload(object);
		if (payload == nullptr || payload->builtin_index >= generated::BUILTINS_COUNT) {
			return 0;
		}
		const generated::BindingBuiltin &builtin =
				generated::BUILTINS[payload->builtin_index];
		godot::Variant result;
		bool found = false;
		std::uint32_t index = 0;
		if (payload->value.get_type() == godot::Variant::DICTIONARY) {
			const std::optional<std::string> key = atom_string(call_context, property);
			if (!key.has_value()) {
				return JS_HasException(call_context) ? -1 : 0;
			}
			const godot::Variant godot_key(godot_string(*key));
			const godot::Dictionary dictionary = payload->value;
			if (dictionary.has(godot_key)) {
				bool valid = false;
				result = payload->value.get_keyed(godot_key, valid);
				found = valid;
			}
		} else if (builtin.indexing_return_type[0] != '\0' &&
				atom_index(call_context, property, index)) {
			bool valid = false;
			bool out_of_bounds = false;
			result = payload->value.get_indexed(
					static_cast<std::int64_t>(index),
					valid,
					out_of_bounds);
			found = valid && !out_of_bounds;
		}
		if (!found) {
			return 0;
		}
		if (descriptor != nullptr) {
			descriptor->flags =
					JS_PROP_ENUMERABLE | JS_PROP_WRITABLE | JS_PROP_CONFIGURABLE;
			descriptor->value = binding->from_variant(result);
			descriptor->getter = JS_UNDEFINED;
			descriptor->setter = JS_UNDEFINED;
			if (JS_IsException(descriptor->value)) {
				return -1;
			}
		}
		return 1;
	}

	static int variant_get_own_property_names(
			JSContext *call_context,
			JSPropertyEnum **property_table,
			std::uint32_t *property_count,
			JSValueConst object) {
		Impl *binding = from_context(call_context);
		WrapperPayload *payload = binding == nullptr
				? nullptr
				: binding->wrapper_payload(object);
		if (payload == nullptr) {
			*property_table = nullptr;
			*property_count = 0;
			return 0;
		}
		std::vector<JSAtom> atoms;
		const generated::BindingBuiltin &builtin =
				generated::BUILTINS[payload->builtin_index];
		if (payload->value.get_type() == godot::Variant::DICTIONARY) {
			const godot::Dictionary dictionary = payload->value;
			const godot::Array keys = dictionary.keys();
			atoms.reserve(static_cast<std::size_t>(keys.size()));
			for (std::int64_t index = 0; index < keys.size(); ++index) {
				if (keys[index].get_type() == godot::Variant::STRING) {
					const std::string key = standard_string(
							static_cast<godot::String>(keys[index]));
					atoms.push_back(JS_NewAtomLen(call_context, key.c_str(), key.size()));
				} else if (keys[index].get_type() == godot::Variant::STRING_NAME) {
					const std::string key = standard_string(static_cast<godot::String>(
							static_cast<godot::StringName>(keys[index])));
					atoms.push_back(JS_NewAtomLen(call_context, key.c_str(), key.size()));
				}
			}
		} else if (builtin.indexing_return_type[0] != '\0') {
			godot::Variant size;
			GDExtensionCallError call_error{};
			payload->value.callp(
					godot::StringName("size"),
					nullptr,
					0,
					size,
					call_error);
			if (call_error.error == GDEXTENSION_CALL_OK) {
				const std::int64_t count = size;
				if (count > 0 &&
						count <= static_cast<std::int64_t>(
										 std::numeric_limits<std::uint32_t>::max())) {
					atoms.reserve(static_cast<std::size_t>(count));
					for (std::uint32_t index = 0; index < static_cast<std::uint32_t>(count); ++index) {
						atoms.push_back(JS_NewAtomUInt32(call_context, index));
					}
				}
			}
		}
		if (atoms.empty()) {
			*property_table = nullptr;
			*property_count = 0;
			return 0;
		}
		auto *result = static_cast<JSPropertyEnum *>(
				js_malloc(call_context, atoms.size() * sizeof(JSPropertyEnum)));
		if (result == nullptr) {
			for (JSAtom atom : atoms) {
				JS_FreeAtom(call_context, atom);
			}
			return -1;
		}
		for (std::size_t index = 0; index < atoms.size(); ++index) {
			result[index].atom = atoms[index];
			result[index].is_enumerable = true;
		}
		*property_table = result;
		*property_count = static_cast<std::uint32_t>(atoms.size());
		return 0;
	}

	static int variant_define_own_property(
			JSContext *call_context,
			JSValueConst object,
			JSAtom property,
			JSValueConst value,
			JSValueConst getter,
			JSValueConst setter,
			int flags) {
		Impl *binding = from_context(call_context);
		WrapperPayload *payload = binding == nullptr
				? nullptr
				: binding->wrapper_payload(object);
		if (payload == nullptr || payload->builtin_index >= generated::BUILTINS_COUNT) {
			return 0;
		}
		const generated::BindingBuiltin &builtin =
				generated::BUILTINS[payload->builtin_index];
		std::uint32_t index = 0;
		const bool keyed = payload->value.get_type() == godot::Variant::DICTIONARY;
		const bool indexed = !keyed && builtin.indexing_return_type[0] != '\0' &&
				atom_index(call_context, property, index);
		if (indexed || keyed) {
			if ((flags & (JS_PROP_HAS_GET | JS_PROP_HAS_SET)) != 0 ||
					!JS_IsUndefined(getter) || !JS_IsUndefined(setter)) {
				JS_ThrowTypeError(
						call_context,
						"Godot indexed and keyed values cannot be JavaScript accessors");
				return -1;
			}
			godot::Variant converted;
			std::string error;
			const std::string expected = indexed
					? std::string(builtin.indexing_return_type)
					: std::string("Variant");
			if (!binding->to_variant(
						call_context,
						value,
						expected,
						converted,
						error)) {
				binding->clear_exception(call_context);
				JS_ThrowTypeError(
						call_context,
						"Godot %s assignment expected %s; received %s: %s",
						indexed ? "indexed" : "keyed",
						expected.c_str(),
						binding->describe_value(call_context, value).c_str(),
						error.c_str());
				return -1;
			}
			if (indexed) {
				bool valid = false;
				bool out_of_bounds = false;
				payload->value.set_indexed(
						static_cast<std::int64_t>(index),
						converted,
						valid,
						out_of_bounds);
				if (!valid || out_of_bounds) {
					JS_ThrowRangeError(
							call_context,
							"Godot %s index %u is out of bounds or read-only",
							builtin.name,
							index);
					return -1;
				}
			} else {
				const std::optional<std::string> key = atom_string(call_context, property);
				if (!key.has_value()) {
					return -1;
				}
				bool valid = false;
				payload->value.set_keyed(
						godot::Variant(godot_string(*key)),
						converted,
						valid);
				if (!valid) {
					JS_ThrowTypeError(
							call_context,
							"Godot Dictionary rejected key '%s'",
							key->c_str());
					return -1;
				}
			}
			return 1;
		}
		return JS_DefineProperty(
				call_context,
				object,
				property,
				value,
				getter,
				setter,
				flags | JS_PROP_NO_EXOTIC);
	}

	static JSValue js_signal_getter(
			JSContext *call_context,
			JSValueConst this_value,
			int,
			JSValueConst *,
			int,
			JSValueConst *function_data) {
		Impl *binding = from_context(call_context);
		std::uint32_t signal_index = 0;
		if (binding == nullptr ||
				!function_data_index(call_context, function_data, signal_index) ||
				signal_index >= generated::SIGNALS_COUNT) {
			return JS_ThrowInternalError(call_context, "Generated Godot signal state is unavailable");
		}
		const generated::BindingSignal &signal = generated::SIGNALS[signal_index];
		return binding->object_signal(
				call_context,
				this_value,
				generated::CLASSES[signal.owner_index].name,
				signal.name);
	}

	static JSValue js_object_free(
			JSContext *call_context,
			JSValueConst this_value,
			int,
			JSValueConst *) {
		Impl *binding = from_context(call_context);
		if (binding == nullptr) {
			return JS_ThrowInternalError(call_context, "Godot binding state is unavailable");
		}
		WrapperPayload *payload = binding->wrapper_payload(this_value);
		GDExtensionObjectPtr object =
				binding->validated_object(call_context, this_value, "Object.free");
		if (object == nullptr || payload == nullptr) {
			return JS_EXCEPTION;
		}
		if (binding->object_is_class(object, "RefCounted")) {
			return JS_ThrowTypeError(
					call_context,
					"Object.free cannot manually destroy RefCounted instance %llu",
					static_cast<unsigned long long>(payload->object_id));
		}
		const std::uint64_t object_id = payload->object_id;
		payload->value.clear();
		godot::gdextension_interface::object_destroy(object);
		const auto cached = binding->object_wrappers.find(object_id);
		if (cached != binding->object_wrappers.end()) {
			JS_FreeValue(call_context, cached->second.weak_reference);
			binding->object_wrappers.erase(cached);
		}
		return JS_UNDEFINED;
	}

	static JSValue js_wrapper_to_string(
			JSContext *call_context,
			JSValueConst this_value,
			int,
			JSValueConst *) {
		Impl *binding = from_context(call_context);
		if (binding == nullptr) {
			return JS_ThrowInternalError(call_context, "Godot binding state is unavailable");
		}
		WrapperPayload *payload = binding->wrapper_payload(this_value);
		if (payload == nullptr) {
			return JS_ThrowTypeError(call_context, "toString requires a Godot wrapper receiver");
		}
		godot::String text;
		switch (payload->value.get_type()) {
			case godot::Variant::STRING_NAME:
				text = static_cast<godot::String>(
						static_cast<godot::StringName>(payload->value));
				break;
			case godot::Variant::NODE_PATH:
				text = static_cast<godot::String>(
						static_cast<godot::NodePath>(payload->value));
				break;
			default:
				text = payload->value.stringify();
				break;
		}
		return javascript_string(call_context, text);
	}

	static JSValue js_callable_create(
			JSContext *call_context,
			JSValueConst,
			int argument_count,
			JSValueConst *arguments) {
		Impl *binding = from_context(call_context);
		if (binding == nullptr) {
			return JS_ThrowInternalError(call_context, "Godot binding state is unavailable");
		}
		JSValueConst target = JS_UNDEFINED;
		JSValueConst function = JS_UNDEFINED;
		std::uint64_t target_object_id = 0;
		if (argument_count == 1 && JS_IsFunction(call_context, arguments[0])) {
			function = arguments[0];
		} else if (argument_count == 2 && JS_IsFunction(call_context, arguments[1])) {
			target = arguments[0];
			function = arguments[1];
			WrapperPayload *target_payload = binding->wrapper_payload(target);
			if (target_payload != nullptr && target_payload->is_object()) {
				if (godot::gdextension_interface::object_get_instance_from_id(
							target_payload->object_id) == nullptr) {
					return JS_ThrowReferenceError(
							call_context,
							"Callable.create target is a freed Godot object");
				}
				target_object_id = target_payload->object_id;
			}
		} else {
			return JS_ThrowTypeError(
					call_context,
					"Callable.create expects (function) or (target, function); received %d argument(s)",
					argument_count);
		}
		std::shared_ptr<CallbackRoot> root = binding->create_callback_root(
				call_context,
				target,
				function,
				target_object_id);
		return binding->from_variant(
				godot::Callable(memnew(JavaScriptCallable(std::move(root)))));
	}

	static JSValue js_signal_as_promise(
			JSContext *call_context,
			JSValueConst this_value,
			int,
			JSValueConst *) {
		Impl *binding = from_context(call_context);
		WrapperPayload *payload = binding == nullptr
				? nullptr
				: binding->wrapper_payload(this_value);
		if (payload == nullptr ||
				payload->value.get_type() != godot::Variant::SIGNAL) {
			return JS_ThrowTypeError(
					call_context,
					"Signal.as_promise requires a Signal receiver");
		}

		JSValue resolving_functions[2] = { JS_UNDEFINED, JS_UNDEFINED };
		ScopedJSValue promise(
				call_context,
				JS_NewPromiseCapability(call_context, resolving_functions));
		ScopedJSValue resolve(call_context, resolving_functions[0]);
		ScopedJSValue reject(call_context, resolving_functions[1]);
		if (JS_IsException(promise.get())) {
			return JS_EXCEPTION;
		}

		std::shared_ptr<CallbackRoot> root = binding->create_callback_root(
				call_context,
				JS_UNDEFINED,
				resolve.get(),
				0);
		// Promise resolve accepts one value, but a zero-argument Godot signal must
		// still be allowed to connect. Extra signal arguments are forwarded and
		// Promise resolution deliberately consumes only the first one.
		root->argument_count = 0;
		godot::Callable callable(memnew(JavaScriptCallable(std::move(root))));
		godot::Signal signal = payload->value;
		const int64_t result = signal.connect(
				callable,
				godot::Object::CONNECT_ONE_SHOT);
		if (result != godot::OK) {
			return JS_ThrowPlainError(
					call_context,
					"Signal.as_promise could not create a one-shot connection (error %lld)",
					static_cast<long long>(result));
		}
		binding->track_signal_connection(signal, callable);
		binding->maybe_prune_signal_connections(false);
		return promise.release();
	}

	static JSValue js_packed_to_array_buffer(
			JSContext *call_context,
			JSValueConst this_value,
			int,
			JSValueConst *) {
		Impl *binding = from_context(call_context);
		WrapperPayload *payload = binding == nullptr
				? nullptr
				: binding->wrapper_payload(this_value);
		if (payload == nullptr ||
				payload->value.get_type() != godot::Variant::PACKED_BYTE_ARRAY) {
			return JS_ThrowTypeError(
					call_context,
					"PackedByteArray.to_array_buffer requires a PackedByteArray receiver");
		}
		const godot::PackedByteArray bytes = payload->value;
		return JS_NewArrayBufferCopy(
				call_context,
				bytes.is_empty() ? nullptr : bytes.ptr(),
				static_cast<std::size_t>(bytes.size()));
	}

	template <typename PackedType, typename ElementType>
	JSValue typed_array_copy(
			JSContext *call_context,
			const godot::Variant &value,
			JSTypedArrayEnum typed_array_type) {
		const PackedType packed = value;
		const auto element_count = static_cast<std::size_t>(packed.size());
		// ptr() of an empty packed array makes Godot report an index error.
		return typed_array_from_bytes(
				call_context,
				element_count == 0U
						? nullptr
						: reinterpret_cast<const std::uint8_t *>(packed.ptr()),
				element_count * sizeof(ElementType),
				element_count,
				typed_array_type);
	}

	JSValue packed_to_typed_array(
			JSContext *call_context,
			const godot::Variant &value) {
		switch (value.get_type()) {
			case godot::Variant::PACKED_BYTE_ARRAY: {
				const godot::PackedByteArray packed = value;
				return JS_NewUint8ArrayCopy(
						call_context,
						packed.is_empty() ? nullptr : packed.ptr(),
						static_cast<std::size_t>(packed.size()));
			}
			case godot::Variant::PACKED_INT32_ARRAY:
				return typed_array_copy<godot::PackedInt32Array, std::int32_t>(
						call_context,
						value,
						JS_TYPED_ARRAY_INT32);
			case godot::Variant::PACKED_INT64_ARRAY:
				return typed_array_copy<godot::PackedInt64Array, std::int64_t>(
						call_context,
						value,
						JS_TYPED_ARRAY_BIG_INT64);
			case godot::Variant::PACKED_FLOAT32_ARRAY:
				return typed_array_copy<godot::PackedFloat32Array, float>(
						call_context,
						value,
						JS_TYPED_ARRAY_FLOAT32);
			case godot::Variant::PACKED_FLOAT64_ARRAY:
				return typed_array_copy<godot::PackedFloat64Array, double>(
						call_context,
						value,
						JS_TYPED_ARRAY_FLOAT64);
			default:
				break;
		}

		godot::Variant elements_variant;
		std::string error;
		if (!construct_variant(
					godot::Variant::ARRAY,
					std::vector<godot::Variant>{ value },
					elements_variant,
					error)) {
			return JS_ThrowTypeError(
					call_context,
					"Packed array copy conversion failed: %s",
					error.c_str());
		}
		const godot::Array elements = elements_variant;
		JSValue result = JS_NewArray(call_context);
		if (JS_IsException(result)) {
			return result;
		}
		for (std::int64_t index = 0; index < elements.size(); ++index) {
			if (JS_SetPropertyUint32(
						call_context,
						result,
						static_cast<std::uint32_t>(index),
						from_variant(elements[index])) < 0) {
				JS_FreeValue(call_context, result);
				return JS_EXCEPTION;
			}
		}
		return result;
	}

	// Plain JavaScript data from a Godot value, deeply (Array#toPlain and
	// Dictionary#toPlain). Array and packed arrays become arrays; Dictionary a
	// plain object whose keys are the Godot string form of the Dictionary keys
	// (own properties, so a "__proto__" key stays data); StringName and
	// NodePath become strings. null, booleans, numbers and strings stay as
	// they are; value types (Vector2, Color, ...) and objects stay wrappers.
	JSValue plain_value(
			JSContext *call_context,
			const godot::Variant &value,
			std::size_t depth) {
		if (depth > MAX_CONVERSION_DEPTH) {
			return JS_ThrowRangeError(
					call_context,
					"toPlain exceeded the maximum nesting depth of %zu (does a container hold itself?)",
					MAX_CONVERSION_DEPTH);
		}
		const godot::Variant::Type type = value.get_type();
		if (type == godot::Variant::STRING_NAME || type == godot::Variant::NODE_PATH) {
			return javascript_string(call_context, static_cast<godot::String>(value));
		}
		if (type == godot::Variant::DICTIONARY) {
			const godot::Dictionary dictionary = value;
			const godot::Array keys = dictionary.keys();
			ScopedJSValue object(call_context, JS_NewObject(call_context));
			if (JS_IsException(object.get())) {
				return JS_EXCEPTION;
			}
			for (std::int64_t index = 0; index < keys.size(); ++index) {
				const godot::Variant key = keys[index];
				JSValue item = plain_value(call_context, dictionary[key], depth + 1);
				if (JS_IsException(item)) {
					return JS_EXCEPTION;
				}
				const std::string name = standard_string(static_cast<godot::String>(key));
				const JSAtom atom = JS_NewAtomLen(call_context, name.data(), name.size());
				const int status = JS_DefinePropertyValue(
						call_context,
						object.get(),
						atom,
						item,
						JS_PROP_C_W_E);
				JS_FreeAtom(call_context, atom);
				if (status < 0) {
					return JS_EXCEPTION;
				}
			}
			return object.release();
		}
		godot::Array array;
		if (type == godot::Variant::ARRAY) {
			array = value;
		} else if (is_packed_variant_type(type)) {
			godot::Variant converted;
			std::string error;
			if (!construct_variant(godot::Variant::ARRAY, { value }, converted, error)) {
				return JS_ThrowPlainError(call_context, "toPlain: %s", error.c_str());
			}
			array = converted;
		} else {
			return from_variant(value);
		}
		ScopedJSValue result(call_context, JS_NewArray(call_context));
		if (JS_IsException(result.get())) {
			return JS_EXCEPTION;
		}
		for (std::int64_t index = 0; index < array.size(); ++index) {
			JSValue item = plain_value(call_context, array[index], depth + 1);
			if (JS_IsException(item) ||
					JS_SetPropertyUint32(
							call_context,
							result.get(),
							static_cast<std::uint32_t>(index),
							item) < 0) {
				return JS_EXCEPTION;
			}
		}
		return result.release();
	}

	static JSValue js_container_to_plain(
			JSContext *call_context,
			JSValueConst this_value,
			int,
			JSValueConst *) {
		Impl *binding = from_context(call_context);
		WrapperPayload *payload = binding == nullptr
				? nullptr
				: binding->wrapper_payload(this_value);
		if (payload == nullptr ||
				(payload->value.get_type() != godot::Variant::ARRAY &&
						payload->value.get_type() != godot::Variant::DICTIONARY)) {
			return JS_ThrowTypeError(
					call_context,
					"toPlain requires a Godot Array or Dictionary receiver");
		}
		return binding->plain_value(call_context, payload->value, 0);
	}

	static JSValue js_packed_to_typed_array(
			JSContext *call_context,
			JSValueConst this_value,
			int,
			JSValueConst *) {
		Impl *binding = from_context(call_context);
		WrapperPayload *payload = binding == nullptr
				? nullptr
				: binding->wrapper_payload(this_value);
		if (payload == nullptr || !is_packed_variant_type(payload->value.get_type())) {
			return JS_ThrowTypeError(
					call_context,
					"toTypedArray requires a packed Godot array receiver");
		}
		return binding->packed_to_typed_array(call_context, payload->value);
	}

	// Components per element of the float-based packed arrays; 0 for the
	// others.
	static int packed_float_components(godot::Variant::Type type) {
		switch (type) {
			case godot::Variant::PACKED_FLOAT32_ARRAY:
			case godot::Variant::PACKED_FLOAT64_ARRAY:
				return 1;
			case godot::Variant::PACKED_VECTOR2_ARRAY:
				return 2;
			case godot::Variant::PACKED_VECTOR3_ARRAY:
				return 3;
			case godot::Variant::PACKED_VECTOR4_ARRAY:
			case godot::Variant::PACKED_COLOR_ARRAY:
				return 4;
			default:
				return 0;
		}
	}

	// The flat components of a float-based packed array as a new
	// Float32Array (one copy, no wrapper per element).
	template <typename Packed, typename Component>
	static JSValue float32_components(
			JSContext *call_context,
			const godot::Variant &value,
			int components) {
		const Packed packed = value;
		const std::size_t count =
				static_cast<std::size_t>(packed.size()) * static_cast<std::size_t>(components);
		if (count == 0U) {
			return typed_array_from_bytes(call_context, nullptr, 0U, 0U, JS_TYPED_ARRAY_FLOAT32);
		}
		if constexpr (std::is_same_v<Component, float>) {
			return typed_array_from_bytes(
					call_context,
					reinterpret_cast<const std::uint8_t *>(packed.ptr()),
					count * sizeof(float),
					count,
					JS_TYPED_ARRAY_FLOAT32);
		} else {
			const auto *source = reinterpret_cast<const Component *>(packed.ptr());
			std::vector<float> converted(count);
			for (std::size_t index = 0; index < count; ++index) {
				converted[index] = static_cast<float>(source[index]);
			}
			return typed_array_from_bytes(
					call_context,
					reinterpret_cast<const std::uint8_t *>(converted.data()),
					count * sizeof(float),
					count,
					JS_TYPED_ARRAY_FLOAT32);
		}
	}

	// PackedFloat32Array, PackedVector2/3/4Array, PackedColorArray:
	// toFloat32Array() returns the flat components ([x0, y0, x1, y1, ...]).
	static JSValue js_packed_to_float32_array(
			JSContext *call_context,
			JSValueConst this_value,
			int,
			JSValueConst *) {
		Impl *binding = from_context(call_context);
		WrapperPayload *payload = binding == nullptr
				? nullptr
				: binding->wrapper_payload(this_value);
		const godot::Variant::Type type = payload == nullptr
				? godot::Variant::NIL
				: payload->value.get_type();
		switch (type) {
			case godot::Variant::PACKED_FLOAT32_ARRAY:
				return float32_components<godot::PackedFloat32Array, float>(
						call_context, payload->value, 1);
			case godot::Variant::PACKED_VECTOR2_ARRAY:
				return float32_components<godot::PackedVector2Array, godot::real_t>(
						call_context, payload->value, 2);
			case godot::Variant::PACKED_VECTOR3_ARRAY:
				return float32_components<godot::PackedVector3Array, godot::real_t>(
						call_context, payload->value, 3);
			case godot::Variant::PACKED_VECTOR4_ARRAY:
				return float32_components<godot::PackedVector4Array, godot::real_t>(
						call_context, payload->value, 4);
			case godot::Variant::PACKED_COLOR_ARRAY:
				return float32_components<godot::PackedColorArray, float>(
						call_context, payload->value, 4);
			default:
				return JS_ThrowTypeError(
						call_context,
						"toFloat32Array requires a PackedFloat32Array, PackedVector2Array, PackedVector3Array, PackedVector4Array or PackedColorArray receiver");
		}
	}

	// Copies `count` numbers of a Float32Array or Float64Array into the
	// components of a packed array.
	template <typename Packed, typename Component>
	static bool fill_packed_components(
			Packed &packed,
			std::size_t elements,
			const std::uint8_t *bytes,
			bool source_is_float64) {
		if (packed.resize(static_cast<std::int64_t>(elements)) != godot::OK) {
			return false;
		}
		if (elements == 0U) {
			return true;
		}
		const std::size_t count = elements * (sizeof(typename std::remove_reference_t<decltype(packed[0])>) / sizeof(Component));
		auto *target = reinterpret_cast<Component *>(packed.ptrw());
		if (source_is_float64 == std::is_same_v<Component, double>) {
			std::memcpy(target, bytes, count * sizeof(Component));
			return true;
		}
		if (source_is_float64) {
			const auto *source = reinterpret_cast<const double *>(bytes);
			for (std::size_t index = 0; index < count; ++index) {
				target[index] = static_cast<Component>(source[index]);
			}
		} else {
			const auto *source = reinterpret_cast<const float *>(bytes);
			for (std::size_t index = 0; index < count; ++index) {
				target[index] = static_cast<Component>(source[index]);
			}
		}
		return true;
	}

	template <typename Packed>
	static bool fill_packed_bytes(Packed &packed, std::size_t elements, const std::uint8_t *bytes) {
		if (packed.resize(static_cast<std::int64_t>(elements)) != godot::OK) {
			return false;
		}
		if (elements != 0U) {
			std::memcpy(
					packed.ptrw(),
					bytes,
					elements * sizeof(typename std::remove_reference_t<decltype(packed[0])>));
		}
		return true;
	}

	// PackedXArray.fromTypedArray(values) for the numeric packed arrays: one
	// copy from a typed array, no Variant per element. Vector and color
	// arrays take flat components ([x0, y0, x1, y1, ...]).
	static JSValue js_packed_from_typed_array(
			JSContext *call_context,
			JSValueConst,
			int argument_count,
			JSValueConst *arguments,
			int,
			JSValueConst *function_data) {
		Impl *binding = from_context(call_context);
		std::uint32_t builtin_index = 0;
		if (binding == nullptr ||
				!function_data_index(call_context, function_data, builtin_index) ||
				builtin_index >= generated::BUILTINS_COUNT) {
			return JS_ThrowInternalError(call_context, "Generated builtin state is unavailable");
		}
		const generated::BindingBuiltin &builtin = generated::BUILTINS[builtin_index];
		const auto type = static_cast<godot::Variant::Type>(builtin.variant_type);
		const int components = packed_float_components(type);
		const char *accepted = type == godot::Variant::PACKED_BYTE_ARRAY
				? "Uint8Array, Uint8ClampedArray or Int8Array"
				: type == godot::Variant::PACKED_INT32_ARRAY
				? "Int32Array"
				: type == godot::Variant::PACKED_INT64_ARRAY
				? "BigInt64Array"
				: "Float32Array or Float64Array";
		const int typed_array_type = argument_count < 1
				? -1
				: JS_GetTypedArrayType(arguments[0]);
		bool accepted_type = false;
		switch (type) {
			case godot::Variant::PACKED_BYTE_ARRAY:
				accepted_type = typed_array_type == JS_TYPED_ARRAY_UINT8 ||
						typed_array_type == JS_TYPED_ARRAY_UINT8C ||
						typed_array_type == JS_TYPED_ARRAY_INT8;
				break;
			case godot::Variant::PACKED_INT32_ARRAY:
				accepted_type = typed_array_type == JS_TYPED_ARRAY_INT32;
				break;
			case godot::Variant::PACKED_INT64_ARRAY:
				accepted_type = typed_array_type == JS_TYPED_ARRAY_BIG_INT64;
				break;
			default:
				accepted_type = components > 0 &&
						(typed_array_type == JS_TYPED_ARRAY_FLOAT32 ||
								typed_array_type == JS_TYPED_ARRAY_FLOAT64);
				break;
		}
		if (!accepted_type) {
			return JS_ThrowTypeError(
					call_context,
					"%s.fromTypedArray expects a %s; received %s",
					builtin.name,
					accepted,
					argument_count < 1
							? "no argument"
							: binding->describe_value(call_context, arguments[0]).c_str());
		}
		std::size_t byte_offset = 0;
		std::size_t byte_length = 0;
		std::size_t bytes_per_element = 0;
		ScopedJSValue buffer(
				call_context,
				JS_GetTypedArrayBuffer(
						call_context,
						arguments[0],
						&byte_offset,
						&byte_length,
						&bytes_per_element));
		if (JS_IsException(buffer.get())) {
			return JS_EXCEPTION;
		}
		std::size_t buffer_size = 0;
		const std::uint8_t *base = JS_GetArrayBuffer(call_context, &buffer_size, buffer.get());
		if (base == nullptr && byte_length != 0U) {
			return JS_EXCEPTION;
		}
		if (bytes_per_element == 0U || byte_offset + byte_length > buffer_size) {
			return JS_ThrowTypeError(
					call_context,
					"%s.fromTypedArray received a detached or out-of-range typed array",
					builtin.name);
		}
		const std::uint8_t *bytes = base == nullptr ? nullptr : base + byte_offset;
		const std::size_t count = byte_length / bytes_per_element;
		if (components > 1 && count % static_cast<std::size_t>(components) != 0U) {
			return JS_ThrowRangeError(
					call_context,
					"%s.fromTypedArray expects a length that is a multiple of %d (flat components); received %zu",
					builtin.name,
					components,
					count);
		}
		const std::size_t elements = components > 1
				? count / static_cast<std::size_t>(components)
				: count;
		const bool float64 = typed_array_type == JS_TYPED_ARRAY_FLOAT64;
		godot::Variant result;
		bool filled = false;
		switch (type) {
			case godot::Variant::PACKED_BYTE_ARRAY: {
				godot::PackedByteArray packed;
				filled = fill_packed_bytes(packed, elements, bytes);
				result = packed;
				break;
			}
			case godot::Variant::PACKED_INT32_ARRAY: {
				godot::PackedInt32Array packed;
				filled = fill_packed_bytes(packed, elements, bytes);
				result = packed;
				break;
			}
			case godot::Variant::PACKED_INT64_ARRAY: {
				godot::PackedInt64Array packed;
				filled = fill_packed_bytes(packed, elements, bytes);
				result = packed;
				break;
			}
			case godot::Variant::PACKED_FLOAT32_ARRAY: {
				godot::PackedFloat32Array packed;
				filled = fill_packed_components<godot::PackedFloat32Array, float>(
						packed, elements, bytes, float64);
				result = packed;
				break;
			}
			case godot::Variant::PACKED_FLOAT64_ARRAY: {
				godot::PackedFloat64Array packed;
				filled = fill_packed_components<godot::PackedFloat64Array, double>(
						packed, elements, bytes, float64);
				result = packed;
				break;
			}
			case godot::Variant::PACKED_VECTOR2_ARRAY: {
				godot::PackedVector2Array packed;
				filled = fill_packed_components<godot::PackedVector2Array, godot::real_t>(
						packed, elements, bytes, float64);
				result = packed;
				break;
			}
			case godot::Variant::PACKED_VECTOR3_ARRAY: {
				godot::PackedVector3Array packed;
				filled = fill_packed_components<godot::PackedVector3Array, godot::real_t>(
						packed, elements, bytes, float64);
				result = packed;
				break;
			}
			case godot::Variant::PACKED_VECTOR4_ARRAY: {
				godot::PackedVector4Array packed;
				filled = fill_packed_components<godot::PackedVector4Array, godot::real_t>(
						packed, elements, bytes, float64);
				result = packed;
				break;
			}
			case godot::Variant::PACKED_COLOR_ARRAY: {
				godot::PackedColorArray packed;
				filled = fill_packed_components<godot::PackedColorArray, float>(
						packed, elements, bytes, float64);
				result = packed;
				break;
			}
			default:
				break;
		}
		if (!filled) {
			return JS_ThrowRangeError(
					call_context,
					"%s.fromTypedArray could not allocate %zu elements",
					builtin.name,
					elements);
		}
		return binding->from_variant(std::move(result));
	}

	static JSValue js_class_is_instance(
			JSContext *call_context,
			JSValueConst,
			int argument_count,
			JSValueConst *arguments,
			int,
			JSValueConst *function_data) {
		Impl *binding = from_context(call_context);
		std::uint32_t class_index = 0;
		if (binding == nullptr || argument_count < 1 ||
				!function_data_index(call_context, function_data, class_index) ||
				class_index >= binding->class_records.size()) {
			return JS_NewBool(call_context, false);
		}
		WrapperPayload *payload = binding->wrapper_payload(arguments[0]);
		GDExtensionObjectPtr object = payload == nullptr || !payload->is_object()
				? nullptr
				: godot::gdextension_interface::object_get_instance_from_id(
						  payload->object_id);
		return JS_NewBool(
				call_context,
				object != nullptr &&
						binding->object_is_class(
								object,
								binding->class_records[class_index].name.c_str()));
	}

	static JSValue js_builtin_is_instance(
			JSContext *call_context,
			JSValueConst,
			int argument_count,
			JSValueConst *arguments,
			int,
			JSValueConst *function_data) {
		Impl *binding = from_context(call_context);
		std::uint32_t builtin_index = 0;
		if (binding == nullptr || argument_count < 1 ||
				!function_data_index(call_context, function_data, builtin_index)) {
			return JS_NewBool(call_context, false);
		}
		WrapperPayload *payload = binding->wrapper_payload(arguments[0]);
		return JS_NewBool(
				call_context,
				payload != nullptr && payload->builtin_index == builtin_index);
	}

	JSValue indexed_function(
			JSCFunctionData *callback,
			const char *name,
			int length,
			std::uint32_t index) const {
		ScopedJSValue data(context, JS_NewInt64(context, index));
		if (JS_IsException(data.get())) {
			return JS_EXCEPTION;
		}
		JSValueConst function_data[] = { data.get() };
		return JS_NewCFunctionData2(
				context,
				callback,
				name,
				length,
				0,
				1,
				function_data);
	}

	bool define_data_function(
			JSValueConst target,
			const char *name,
			JSCFunctionData *callback,
			int length,
			std::uint32_t index) const {
		return JS_SetPropertyStr(
					   context,
					   target,
					   name,
					   indexed_function(callback, name, length, index)) >= 0;
	}

	bool define_indexed_accessor(
			JSValueConst prototype,
			const char *name,
			JSCFunctionData *getter_callback,
			JSCFunctionData *setter_callback,
			std::uint32_t index) const {
		ScopedJSValue getter(
				context,
				indexed_function(getter_callback, name, 0, index));
		ScopedJSValue setter(
				context,
				setter_callback == nullptr
						? JS_UNDEFINED
						: indexed_function(setter_callback, name, 1, index));
		if (JS_IsException(getter.get()) || JS_IsException(setter.get())) {
			return false;
		}
		const JSAtom atom = JS_NewAtom(context, name);
		if (atom == JS_ATOM_NULL) {
			return false;
		}
		const int status = JS_DefinePropertyGetSet(
				context,
				prototype,
				atom,
				getter.release(),
				setter.release(),
				JS_PROP_ENUMERABLE | JS_PROP_CONFIGURABLE);
		JS_FreeAtom(context, atom);
		return status >= 0;
	}

	JSValue enum_object(
			const generated::BindingEnum &binding_enum,
			bool freeze = true) const {
		JSValue object = JS_NewObject(context);
		if (JS_IsException(object)) {
			return object;
		}
		for (std::uint32_t offset = 0; offset < binding_enum.values_count; ++offset) {
			const generated::BindingEnumValue &value =
					generated::ENUM_VALUES[binding_enum.values_offset + offset];
			if (JS_SetPropertyStr(
						context,
						object,
						value.name,
						javascript_integer(context, value.value)) < 0) {
				JS_FreeValue(context, object);
				return JS_EXCEPTION;
			}
		}
		if (freeze && JS_FreezeObject(context, object) < 0) {
			JS_FreeValue(context, object);
			return JS_EXCEPTION;
		}
		return object;
	}

	bool define_enums(
			JSValueConst target,
			std::uint32_t enums_offset,
			std::uint32_t enums_count) const {
		for (std::uint32_t offset = 0; offset < enums_count; ++offset) {
			const generated::BindingEnum &binding_enum =
					generated::ENUMS[enums_offset + offset];
			std::string name(binding_enum.name);
			const std::size_t separator = name.rfind('.');
			if (separator != std::string::npos) {
				name = name.substr(separator + 1);
			}
			if (!define_own_value(target, name.c_str(), enum_object(binding_enum))) {
				return false;
			}
		}
		return true;
	}

	// Only the two objects of a class and their places in the prototype chains.
	// An app uses some dozens of the classes, so the members come with the
	// first use (see ensure_class_ready), and `prototype` is one of them.
	bool build_class(std::uint32_t class_index, std::vector<bool> &building) {
		if (!JS_IsUndefined(class_prototypes[class_index])) {
			return true;
		}
		if (building[class_index]) {
			JS_ThrowInternalError(
					context,
					"Generated Godot class inheritance contains a cycle at %s",
					generated::CLASSES[class_index].name);
			return false;
		}
		building[class_index] = true;
		const generated::BindingClass &binding_class = generated::CLASSES[class_index];
		JSValue parent_prototype = JS_NULL;
		if (binding_class.inherits != nullptr && binding_class.inherits[0] != '\0') {
			const auto parent = class_index_by_name.find(binding_class.inherits);
			if (parent == class_index_by_name.end() || !build_class(parent->second, building)) {
				return false;
			}
			parent_prototype = class_prototypes[parent->second];
		}
		ScopedJSValue prototype(context, JS_NewObjectProto(context, parent_prototype));
		if (JS_IsException(prototype.get())) {
			return false;
		}
		const std::uint32_t parent_index = class_records[class_index].parent;
		ScopedJSValue constructor(
				context,
				new_class_constructor(
						class_index,
						parent_index == NO_INDEX
								? JS_UNDEFINED
								: class_constructors[parent_index]));
		if (JS_IsException(constructor.get())) {
			return false;
		}
		class_index_by_prototype[JS_VALUE_GET_PTR(prototype.get())] = class_index;
		class_prototypes[class_index] = prototype.release();
		class_constructors[class_index] = constructor.release();
		building[class_index] = false;
		return true;
	}

	// The members of a class from the generated tables.
	bool define_generated_members(std::uint32_t class_index) {
		const generated::BindingClass &binding_class = generated::CLASSES[class_index];
		const JSValueConst prototype = class_prototypes[class_index];
		const JSValueConst constructor = class_constructors[class_index];
		if (JS_SetConstructor(context, constructor, prototype) < 0) {
			return false;
		}
		for (std::uint32_t offset = 0; offset < binding_class.methods_count; ++offset) {
			const std::uint32_t method_index = binding_class.methods_offset + offset;
			const generated::BindingMethod &method = generated::METHODS[method_index];
			if ((method.flags & METHOD_STATIC) == 0 &&
					!define_data_function(
							prototype,
							method.name,
							js_method,
							method.required_arguments_count,
							method_index)) {
				return false;
			}
		}
		for (std::uint32_t offset = 0; offset < binding_class.properties_count; ++offset) {
			const std::uint32_t property_index = binding_class.properties_offset + offset;
			const generated::BindingProperty &property = generated::PROPERTIES[property_index];
			if (!define_indexed_accessor(
						prototype,
						property.name,
						js_property_getter,
						property.setter != nullptr && property.setter[0] != '\0'
								? js_property_setter
								: nullptr,
						property_index)) {
				return false;
			}
		}
		for (std::uint32_t offset = 0; offset < binding_class.signals_count; ++offset) {
			const std::uint32_t signal_index = binding_class.signals_offset + offset;
			const generated::BindingSignal &signal = generated::SIGNALS[signal_index];
			if (!define_indexed_accessor(
						prototype,
						signal.name,
						js_signal_getter,
						nullptr,
						signal_index)) {
				return false;
			}
		}
		if (std::strcmp(binding_class.name, "Object") == 0) {
			if (JS_SetPropertyStr(
						context,
						prototype,
						"free",
						JS_NewCFunction(context, js_object_free, "free", 0)) < 0) {
				return false;
			}
		}
		if (JS_SetPropertyStr(
					context,
					prototype,
					"toString",
					JS_NewCFunction(context, js_wrapper_to_string, "toString", 0)) < 0) {
			return false;
		}
		for (std::uint32_t offset = 0; offset < binding_class.methods_count; ++offset) {
			const std::uint32_t method_index = binding_class.methods_offset + offset;
			const generated::BindingMethod &method = generated::METHODS[method_index];
			if ((method.flags & METHOD_STATIC) != 0 &&
					!define_own_value(
							constructor,
							method.name,
							indexed_function(
									js_method,
									method.name,
									method.required_arguments_count,
									method_index))) {
				return false;
			}
		}
		for (std::uint32_t offset = 0; offset < binding_class.constants_count; ++offset) {
			const generated::BindingConstant &constant =
					generated::CONSTANTS[binding_class.constants_offset + offset];
			if (!define_own_value(
						constructor,
						constant.name,
						javascript_integer(context, constant.value))) {
				return false;
			}
		}
		// On an engine newer than the tables, class enums may have gained
		// values: they are left out here, so that their first lookup reaches
		// materialize_class (define_supplemented_enums).
		if (!supplement_generated_classes &&
				!define_enums(
						constructor,
						binding_class.enums_offset,
						binding_class.enums_count)) {
			return false;
		}
		return true;
	}

	// Creates the constructor of a Godot class: a callable object of the
	// GodotClass JavaScript class, whose [[Prototype]] is the parent
	// constructor so static members are inherited as in ES classes.
	JSValue new_class_constructor(std::uint32_t class_index, JSValueConst parent_constructor) {
		const ClassRecord &record = class_records[class_index];
		JSValue constructor = JS_NewObjectProtoClass(
				context,
				JS_IsUndefined(parent_constructor) ? function_prototype : parent_constructor,
				constructor_class_id);
		if (JS_IsException(constructor)) {
			return constructor;
		}
		ScopedJSValue owned(context, constructor);
		if (JS_SetOpaque(
					constructor,
					reinterpret_cast<void *>(static_cast<std::uintptr_t>(class_index) + 1U)) < 0) {
			return JS_ThrowInternalError(context, "QuickJS-ng rejected Godot class state");
		}
		if (!JS_SetConstructorBit(context, constructor, true)) {
			return JS_ThrowInternalError(
					context,
					"QuickJS-ng could not mark %s as a constructor",
					record.name.c_str());
		}
		if (JS_DefinePropertyValueStr(
					context,
					constructor,
					"length",
					JS_NewInt32(context, 0),
					JS_PROP_CONFIGURABLE) < 0 ||
				JS_DefinePropertyValueStr(
						context,
						constructor,
						"name",
						JS_NewStringLen(context, record.name.data(), record.name.size()),
						JS_PROP_CONFIGURABLE) < 0 ||
				!define_own_value(
						constructor,
						"is_instance",
						indexed_function(js_class_is_instance, "is_instance", 1, class_index))) {
			return JS_EXCEPTION;
		}
		return owned.release();
	}

	// Defines a writable, enumerable, configurable own data property
	// without looking up the prototype chain (which would run the member
	// lookup of parent constructors).
	bool define_own_value(JSValueConst target, const char *name, JSValue value) const {
		if (JS_IsException(value)) {
			return false;
		}
		return JS_DefinePropertyValueStr(context, target, name, value, JS_PROP_C_W_E) >= 0;
	}

	int has_own_property(JSValueConst target, const char *name) const {
		const JSAtom atom = JS_NewAtom(context, name);
		if (atom == JS_ATOM_NULL) {
			return -1;
		}
		const int result = JS_GetOwnProperty(context, nullptr, target, atom);
		JS_FreeAtom(context, atom);
		return result;
	}

	std::optional<std::uint32_t> register_dynamic_class(
			const std::string &class_name,
			std::string &error) {
		const auto existing = class_index_by_name.find(class_name);
		if (existing != class_index_by_name.end()) {
			return existing->second;
		}
		if (context == nullptr) {
			error = "the JavaScript context is not ready";
			return std::nullopt;
		}
		std::string parent_name;
		if (!reflect_parent_class(class_name, parent_name, error)) {
			return std::nullopt;
		}
		if (parent_name.empty()) {
			error = "ClassDB reports no parent class (unknown class)";
			return std::nullopt;
		}
		const std::optional<std::uint32_t> parent = register_dynamic_class(parent_name, error);
		if (!parent.has_value()) {
			return std::nullopt;
		}
		const std::uint32_t class_index = static_cast<std::uint32_t>(class_records.size());
		ClassRecord record;
		record.name = class_name;
		record.godot_name = godot::StringName(godot_string(class_name));
		record.godot_name_ready = true;
		record.parent = *parent;
		class_records.push_back(std::move(record));
		class_members_ready.push_back(0U);
		class_prototypes.push_back(JS_UNDEFINED);
		class_constructors.push_back(JS_UNDEFINED);
		ScopedJSValue prototype(
				context,
				JS_NewObjectProto(context, class_prototypes[*parent]));
		ScopedJSValue constructor(
				context,
				JS_IsException(prototype.get())
						? JS_EXCEPTION
						: new_class_constructor(class_index, class_constructors[*parent]));
		if (JS_IsException(constructor.get()) ||
				JS_SetConstructor(context, constructor.get(), prototype.get()) < 0) {
			class_records.pop_back();
			class_members_ready.pop_back();
			class_prototypes.pop_back();
			class_constructors.pop_back();
			error = exception_text(context);
			return std::nullopt;
		}
		class_index_by_name.emplace(class_name, class_index);
		class_index_by_prototype[JS_VALUE_GET_PTR(prototype.get())] = class_index;
		class_prototypes[class_index] = prototype.release();
		class_constructors[class_index] = constructor.release();
		return class_index;
	}

	// Puts the members of a class and its ancestors on their prototypes and
	// constructors. Hot path: one flag test.
	bool ensure_class_ready(std::uint32_t class_index) {
		if (class_index >= class_members_ready.size() ||
				class_members_ready[class_index] != 0U) {
			return true;
		}
		std::vector<std::uint32_t> chain;
		for (std::uint32_t index = class_index;
				index != NO_INDEX && index < class_members_ready.size() &&
				class_members_ready[index] == 0U;
				index = class_records[index].parent) {
			chain.push_back(index);
		}
		for (auto iterator = chain.rbegin(); iterator != chain.rend(); ++iterator) {
			if (!materialize_class(*iterator)) {
				return false;
			}
		}
		return true;
	}

	// The enums of a generated class on an engine newer than the tables:
	// every pinned enum with its pinned values; where ClassDB lists the enum
	// for the class, the engine's values (new members, grown *_MAX values)
	// replace and extend them. Godot can move an enum to a new base class
	// (StreamPeerTCP.Status moved to StreamPeerSocket), so a pinned enum
	// stays on the class that the pinned API declares it on, whatever
	// ClassDB lists for the class itself.
	bool define_supplemented_enums(
			std::uint32_t class_index,
			JSValueConst constructor,
			const std::vector<ReflectedEnum> &reflected_enums) {
		const generated::BindingClass &binding_class = generated::CLASSES[class_index];
		for (std::uint32_t offset = 0; offset < binding_class.enums_count; ++offset) {
			const generated::BindingEnum &binding_enum =
					generated::ENUMS[binding_class.enums_offset + offset];
			std::string name(binding_enum.name);
			const std::size_t separator = name.rfind('.');
			if (separator != std::string::npos) {
				name = name.substr(separator + 1);
			}
			const int exists = has_own_property(constructor, name.c_str());
			if (exists < 0) {
				return false;
			}
			if (exists > 0) {
				continue;
			}
			ScopedJSValue values(context, enum_object(binding_enum, false));
			if (JS_IsException(values.get())) {
				return false;
			}
			for (const ReflectedEnum &reflected_enum : reflected_enums) {
				if (reflected_enum.name != name) {
					continue;
				}
				for (const ReflectedConstant &value : reflected_enum.values) {
					if (JS_SetPropertyStr(
								context,
								values.get(),
								value.name.c_str(),
								javascript_integer(context, value.value)) < 0) {
						return false;
					}
				}
			}
			if (JS_FreezeObject(context, values.get()) < 0 ||
					!define_own_value(constructor, name.c_str(), values.release())) {
				return false;
			}
		}
		return true;
	}

	bool materialize_class(std::uint32_t class_index) {
		// Mark first: member lookups during materialization must not
		// re-enter it.
		class_members_ready[class_index] = 1U;
		ClassRecord &record = class_records[class_index];
		class_godot_name(class_index);
		const JSValueConst prototype = class_prototypes[class_index];
		const JSValueConst constructor = class_constructors[class_index];
		if (record.generated) {
			if (!define_generated_members(class_index)) {
				return false;
			}
			if (!supplement_generated_classes) {
				return true;
			}
		}
		ReflectedClass reflected;
		std::string error;
		const bool class_reflected = reflect_class(record.name, reflected, error);
		// Pinned enums do not depend on ClassDB: define them also when the
		// class cannot be reflected.
		if (record.generated && supplement_generated_classes &&
				!define_supplemented_enums(class_index, constructor, reflected.enums)) {
			return false;
		}
		if (!class_reflected) {
			warn("could not reflect Godot class " + record.name + ": " + error);
			return true;
		}
		if (!record.generated) {
			record.instantiable = reflected.instantiable;
			record.refcounted = reflected.refcounted;
		}
		for (const ReflectedMethod &method : reflected.methods) {
			// A name-only method (release template) may be static or not:
			// define it on both sides.
			for (const bool as_static : { false, true }) {
				if (!method.name_only && as_static != method.is_static) {
					continue;
				}
				const JSValueConst target = as_static ? constructor : prototype;
				const int exists = has_own_property(target, method.name.c_str());
				if (exists < 0) {
					return false;
				}
				if (exists > 0) {
					continue;
				}
				const auto method_index = static_cast<std::uint32_t>(dynamic_methods.size());
				DynamicMethod &entry = dynamic_methods.emplace_back();
				entry.owner = class_index;
				entry.name = method.name;
				entry.godot_name = godot::StringName(godot_string(method.name));
				entry.arguments = method.arguments;
				entry.required_arguments_count = method.required_arguments_count;
				entry.flags = (as_static ? METHOD_STATIC : 0U) |
						(method.is_vararg ? METHOD_VARARG : 0U) |
						(method.is_virtual ? METHOD_VIRTUAL : 0U);
				entry.has_hash = method.has_hash;
				entry.hash = method.hash;
				if (!define_own_value(
							target,
							method.name.c_str(),
							indexed_function(
									js_dynamic_method,
									method.name.c_str(),
									method.required_arguments_count,
									method_index))) {
					return false;
				}
				if (as_static && !method.name_only) {
					record.static_value_names.push_back(method.name);
				}
			}
		}
		for (const ReflectedProperty &property : reflected.properties) {
			const int exists = has_own_property(prototype, property.name.c_str());
			if (exists < 0) {
				return false;
			}
			if (exists > 0) {
				continue;
			}
			const auto property_index = static_cast<std::uint32_t>(dynamic_properties.size());
			DynamicProperty &entry = dynamic_properties.emplace_back();
			entry.owner = class_index;
			entry.name = property.name;
			entry.godot_name = godot::StringName(godot_string(property.name));
			entry.type = property.type;
			if (!define_indexed_accessor(
						prototype,
						property.name.c_str(),
						js_dynamic_property_getter,
						reflect_property_writable(record.name, property.name)
								? js_dynamic_property_setter
								: nullptr,
						property_index)) {
				return false;
			}
		}
		for (const ReflectedSignal &signal : reflected.signals) {
			const int exists = has_own_property(prototype, signal.name.c_str());
			if (exists < 0) {
				return false;
			}
			if (exists > 0) {
				continue;
			}
			const auto signal_index = static_cast<std::uint32_t>(dynamic_signals.size());
			DynamicSignal &entry = dynamic_signals.emplace_back();
			entry.owner = class_index;
			entry.name = signal.name;
			if (!define_indexed_accessor(
						prototype,
						signal.name.c_str(),
						js_dynamic_signal_getter,
						nullptr,
						signal_index)) {
				return false;
			}
		}
		for (const ReflectedConstant &constant : reflected.constants) {
			const int exists = has_own_property(constructor, constant.name.c_str());
			if (exists < 0) {
				return false;
			}
			if (exists > 0) {
				continue;
			}
			if (!define_own_value(
						constructor,
						constant.name.c_str(),
						javascript_integer(context, constant.value))) {
				return false;
			}
			record.static_value_names.push_back(constant.name);
		}
		for (const ReflectedEnum &reflected_enum : reflected.enums) {
			const int exists = has_own_property(constructor, reflected_enum.name.c_str());
			if (exists < 0) {
				return false;
			}
			if (exists > 0) {
				continue;
			}
			ScopedJSValue values(context, JS_NewObject(context));
			if (JS_IsException(values.get())) {
				return false;
			}
			for (const ReflectedConstant &value : reflected_enum.values) {
				if (!define_own_value(
							values.get(),
							value.name.c_str(),
							javascript_integer(context, value.value))) {
					return false;
				}
			}
			if (JS_FreezeObject(context, values.get()) < 0 ||
					!define_own_value(
							constructor,
							reflected_enum.name.c_str(),
							values.release())) {
				return false;
			}
			if (std::find(
						record.static_value_names.begin(),
						record.static_value_names.end(),
						reflected_enum.name) == record.static_value_names.end()) {
				record.static_value_names.push_back(reflected_enum.name);
			}
		}
		return true;
	}

	bool build_builtin(std::uint32_t builtin_index) {
		const generated::BindingBuiltin &builtin = generated::BUILTINS[builtin_index];
		ScopedJSValue prototype(context, JS_NewObject(context));
		if (JS_IsException(prototype.get())) {
			return false;
		}
		for (std::uint32_t offset = 0; offset < builtin.methods_count; ++offset) {
			const std::uint32_t method_index = builtin.methods_offset + offset;
			const generated::BindingMethod &method = generated::METHODS[method_index];
			if ((method.flags & METHOD_STATIC) == 0 &&
					!define_data_function(
							prototype.get(),
							method.name,
							js_method,
							method.required_arguments_count,
							method_index)) {
				return false;
			}
		}
		for (std::uint32_t offset = 0; offset < builtin.members_count; ++offset) {
			const std::uint32_t member_index = builtin.members_offset + offset;
			const generated::BindingBuiltinMember &member =
					generated::BUILTIN_MEMBERS[member_index];
			if (!define_indexed_accessor(
						prototype.get(),
						member.name,
						js_builtin_member_getter,
						js_builtin_member_setter,
						member_index)) {
				return false;
			}
		}
		if (JS_SetPropertyStr(
					context,
					prototype.get(),
					"toString",
					JS_NewCFunction(context, js_wrapper_to_string, "toString", 0)) < 0) {
			return false;
		}
		if (is_packed_variant_type(
					static_cast<godot::Variant::Type>(builtin.variant_type))) {
			if (JS_SetPropertyStr(
						context,
						prototype.get(),
						"toTypedArray",
						JS_NewCFunction(
								context,
								js_packed_to_typed_array,
								"toTypedArray",
								0)) < 0) {
				return false;
			}
		}
		const auto builtin_type = static_cast<godot::Variant::Type>(builtin.variant_type);
		if (packed_float_components(builtin_type) > 0 &&
				builtin_type != godot::Variant::PACKED_FLOAT64_ARRAY &&
				JS_SetPropertyStr(
						context,
						prototype.get(),
						"toFloat32Array",
						JS_NewCFunction(
								context,
								js_packed_to_float32_array,
								"toFloat32Array",
								0)) < 0) {
			return false;
		}
		if ((std::strcmp(builtin.name, "Array") == 0 ||
					std::strcmp(builtin.name, "Dictionary") == 0) &&
				JS_SetPropertyStr(
						context,
						prototype.get(),
						"toPlain",
						JS_NewCFunction(context, js_container_to_plain, "toPlain", 0)) < 0) {
			return false;
		}
		if (std::strcmp(builtin.name, "PackedByteArray") == 0 &&
				JS_SetPropertyStr(
						context,
						prototype.get(),
						"to_array_buffer",
						JS_NewCFunction(
								context,
								js_packed_to_array_buffer,
								"to_array_buffer",
								0)) < 0) {
			return false;
		}
		if (std::strcmp(builtin.name, "Signal") == 0 &&
				JS_SetPropertyStr(
						context,
						prototype.get(),
						"as_promise",
						JS_NewCFunction(
								context,
								js_signal_as_promise,
								"as_promise",
								0)) < 0) {
			return false;
		}

		ScopedJSValue constructor(
				context,
				indexed_function(
						js_builtin_constructor,
						builtin.name,
						0,
						builtin_index));
		if (JS_IsException(constructor.get())) {
			return false;
		}
		if (!define_data_function(
					constructor.get(),
					"is_instance",
					js_builtin_is_instance,
					1,
					builtin_index)) {
			return false;
		}
		if (is_packed_variant_type(builtin_type) &&
				builtin_type != godot::Variant::PACKED_STRING_ARRAY &&
				!define_data_function(
						constructor.get(),
						"fromTypedArray",
						js_packed_from_typed_array,
						1,
						builtin_index)) {
			return false;
		}
		for (std::uint32_t offset = 0; offset < builtin.methods_count; ++offset) {
			const std::uint32_t method_index = builtin.methods_offset + offset;
			const generated::BindingMethod &method = generated::METHODS[method_index];
			if ((method.flags & METHOD_STATIC) != 0 &&
					!define_data_function(
							constructor.get(),
							method.name,
							js_method,
							method.required_arguments_count,
							method_index)) {
				return false;
			}
		}
		if (std::strcmp(builtin.name, "Callable") == 0 &&
				JS_SetPropertyStr(
						context,
						constructor.get(),
						"create",
						JS_NewCFunction(
								context,
								js_callable_create,
								"create",
								2)) < 0) {
			return false;
		}
		for (std::uint32_t offset = 0; offset < builtin.constants_count; ++offset) {
			const generated::BindingBuiltinConstant &constant =
					generated::BUILTIN_CONSTANTS[builtin.constants_offset + offset];
			godot::Variant value;
			godot::StringName constant_name(constant.name);
			godot::gdextension_interface::variant_get_constant_value(
					static_cast<GDExtensionVariantType>(builtin.variant_type),
					constant_name._native_ptr(),
					value._native_ptr());
			if (JS_SetPropertyStr(
						context,
						constructor.get(),
						constant.name,
						from_variant(value)) < 0) {
				return false;
			}
		}
		if (!define_enums(
					constructor.get(),
					builtin.enums_offset,
					builtin.enums_count)) {
			return false;
		}
		if (JS_SetConstructor(context, constructor.get(), prototype.get()) < 0) {
			return false;
		}
		if (!JS_SetConstructorBit(context, constructor.get(), true)) {
			JS_ThrowInternalError(
					context,
					"QuickJS-ng could not mark %s as a constructor",
					builtin.name);
			return false;
		}
		JS_SetClassProto(
				context,
				builtin_class_ids[builtin_index],
				JS_DupValue(context, prototype.get()));
		builtin_prototypes[builtin_index] = prototype.release();
		builtin_constructors[builtin_index] = constructor.release();
		return true;
	}

	// Calls an Engine query that returns bool; false when the call fails.
	bool query_engine(const char *method, const godot::Variant *argument = nullptr) {
		godot::StringName engine_name("Engine");
		GDExtensionObjectPtr owner =
				godot::gdextension_interface::global_get_singleton(
						engine_name._native_ptr());
		if (owner == nullptr) {
			return false;
		}
		godot::Variant engine = object_variant(owner);
		godot::Variant result;
		GDExtensionCallError call_error{};
		engine.callp(
				godot::StringName(method),
				argument == nullptr ? nullptr : &argument,
				argument == nullptr ? 0 : 1,
				result,
				call_error);
		return call_error.error == GDEXTENSION_CALL_OK && static_cast<bool>(result);
	}

	bool is_editor_runtime() {
		if (!editor_hint_cache.has_value()) {
			editor_hint_cache = query_engine("is_editor_hint");
		}
		return *editor_hint_cache;
	}

	// null for a singleton that this engine does not have: an editor one outside
	// the editor, or one that the platform lacks (TextureStreaming on Web).
	JSValue singleton_object(std::uint32_t singleton_index) {
		const generated::BindingSingleton &singleton = generated::SINGLETONS[singleton_index];
		if (singleton.class_index >= 0 &&
				std::strcmp(
						generated::CLASSES[singleton.class_index].api_type,
						"editor") == 0 &&
				!is_editor_runtime()) {
			return JS_NULL;
		}
		const godot::Variant name = godot::StringName(singleton.name);
		if (!query_engine("has_singleton", &name)) {
			return JS_NULL;
		}
		return named_singleton_object(singleton.name);
	}

	// Wraps an engine singleton and copies the integer constants, enums and
	// static methods of its class and its ancestors onto it, so `Engine.SomeEnum` works on
	// the object. The runtime class can be a platform subclass of the
	// declared one (Godot's IP singleton is an IPUnix).
	//
	// Filling the members of the singleton's class now would fill dozens of
	// large server classes at every runtime start. So the wrapper gets a lazy
	// prototype in front of its class prototype: the first property lookup
	// that reaches it fills the class and copies the static values;
	// afterwards it only passes lookups on. It stays in the chain until the
	// frame ends (see release_lazy_prototypes): removing it during a lookup
	// would free the object that QuickJS's lookup loop continues from.
	JSValue named_singleton_object(const char *name) {
		godot::StringName singleton_name(name);
		GDExtensionObjectPtr owner =
				godot::gdextension_interface::global_get_singleton(
						singleton_name._native_ptr());
		if (owner == nullptr) {
			return JS_ThrowPlainError(context, "Godot singleton %s is unavailable", name);
		}
		JSValue wrapper = wrap_object(object_variant(owner), JS_UNDEFINED, true);
		WrapperPayload *payload = JS_IsException(wrapper) ? nullptr : wrapper_payload(wrapper);
		if (payload == nullptr || payload->class_index >= class_records.size()) {
			return wrapper;
		}
		const std::uint32_t class_index = payload->class_index;
		if (class_members_ready[class_index] != 0U) {
			if (!copy_static_values(wrapper, class_index)) {
				JS_FreeValue(context, wrapper);
				return JS_EXCEPTION;
			}
			return wrapper;
		}
		JSValue lazy_prototype = JS_NewObjectProtoClass(
				context,
				class_prototypes[class_index],
				lazy_prototype_class_id);
		if (JS_IsException(lazy_prototype)) {
			JS_FreeValue(context, wrapper);
			return JS_EXCEPTION;
		}
		auto *state = new LazyPrototypeState{ class_index, payload->object_id, false };
		JS_SetOpaque(lazy_prototype, state);
		const int status = JS_SetPrototype(context, wrapper, lazy_prototype);
		JS_FreeValue(context, lazy_prototype);
		if (status < 0) {
			JS_FreeValue(context, wrapper);
			return JS_EXCEPTION;
		}
		return wrapper;
	}

	// The static values of the class and of its ancestors; the nearest class
	// wins when names repeat.
	bool copy_static_values(JSValueConst wrapper, std::uint32_t class_index) {
		for (std::uint32_t index = class_index;
				index != NO_INDEX && index < class_records.size();
				index = class_records[index].parent) {
			const JSValueConst constructor = class_constructors[index];
			for (const std::string &value_name : class_records[index].static_value_names) {
				const int exists = has_own_property(wrapper, value_name.c_str());
				if (exists < 0) {
					return false;
				}
				if (exists > 0) {
					continue;
				}
				ScopedJSValue value(
						context,
						JS_GetPropertyStr(context, constructor, value_name.c_str()));
				if (JS_IsException(value.get()) ||
						!define_own_value(wrapper, value_name.c_str(), value.release())) {
					return false;
				}
			}
		}
		return true;
	}

	static void lazy_prototype_finalizer(JSRuntime *, JSValueConst value) {
		JSClassID class_id = 0;
		delete static_cast<LazyPrototypeState *>(JS_GetAnyOpaque(value, &class_id));
	}

	static int lazy_prototype_get_own_property(
			JSContext *call_context,
			JSPropertyDescriptor *descriptor,
			JSValueConst object,
			JSAtom property) {
		Impl *binding = from_context(call_context);
		auto *state = binding == nullptr
				? nullptr
				: static_cast<LazyPrototypeState *>(
						  JS_GetOpaque(object, binding->lazy_prototype_class_id));
		if (state == nullptr || state->resolved) {
			return 0;
		}
		state->resolved = true;
		const std::uint32_t class_index = state->class_index;
		if (!binding->ensure_class_ready(class_index)) {
			return -1;
		}
		binding->used_lazy_prototypes.push_back(*state);
		ScopedJSValue wrapper(call_context, binding->cached_wrapper(state->object_id));
		if (JS_IsException(wrapper.get())) {
			return -1;
		}
		if (JS_IsObject(wrapper.get())) {
			if (!binding->copy_static_values(wrapper.get(), class_index)) {
				return -1;
			}
			// The lookup started on the wrapper, before the copy.
			const int own = JS_GetOwnProperty(call_context, descriptor, wrapper.get(), property);
			if (own != 0) {
				return own;
			}
		}
		// Not found here: QuickJS continues with the class prototype chain
		// behind this (still referenced) object.
		return 0;
	}

	// Each lookup on a singleton would ask its lazy prototype again.
	void release_lazy_prototypes() {
		for (const LazyPrototypeState &state : used_lazy_prototypes) {
			ScopedJSValue wrapper(context, cached_wrapper(state.object_id));
			if (JS_IsException(wrapper.get()) ||
					(JS_IsObject(wrapper.get()) &&
							JS_SetPrototype(context, wrapper.get(), class_prototypes[state.class_index]) < 0)) {
				clear_exception(context);
			}
		}
		used_lazy_prototypes.clear();
	}

	// The live wrapper of an object, or undefined.
	JSValue cached_wrapper(std::uint64_t object_id) {
		const auto cached = object_wrappers.find(object_id);
		return cached == object_wrappers.end()
				? JS_UNDEFINED
				: dereference_weak_reference(cached->second.weak_reference);
	}

	JSValue variant_namespace() const {
		JSValue object = JS_NewObject(context);
		if (JS_IsException(object)) {
			return object;
		}
		for (std::uint32_t index = generated::GLOBAL_ENUMS_OFFSET;
				index < generated::ENUMS_COUNT;
				++index) {
			const generated::BindingEnum &binding_enum = generated::ENUMS[index];
			const std::string name(binding_enum.name);
			if (!starts_with(name, "Variant.")) {
				continue;
			}
			if (JS_SetPropertyStr(
						context,
						object,
						name.substr(std::strlen("Variant.")).c_str(),
						enum_object(binding_enum)) < 0) {
				JS_FreeValue(context, object);
				return JS_EXCEPTION;
			}
		}
		if (JS_FreezeObject(context, object) < 0) {
			JS_FreeValue(context, object);
			return JS_EXCEPTION;
		}
		return object;
	}

	bool create_module_object() {
		ScopedJSValue object(context, JS_NewObject(context));
		if (JS_IsException(object.get())) {
			return false;
		}
		for (std::uint32_t index = 0; index < generated::EXPORTS_COUNT; ++index) {
			const generated::BindingExport &binding_export = generated::EXPORTS[index];
			JSValue value = JS_UNDEFINED;
			switch (binding_export.kind) {
				case generated::BindingExportKind::CLASS:
					value = JS_DupValue(context, class_constructors[binding_export.index]);
					break;
				case generated::BindingExportKind::SINGLETON:
					value = singleton_object(binding_export.index);
					break;
				case generated::BindingExportKind::BUILTIN:
					value = JS_DupValue(context, builtin_constructors[binding_export.index]);
					break;
				case generated::BindingExportKind::UTILITY: {
					const generated::BindingUtility &utility =
							generated::UTILITIES[binding_export.index];
					const generated::BindingMethod &method =
							generated::METHODS[utility.method_index];
					value = indexed_function(
							js_utility,
							utility.name,
							method.required_arguments_count,
							binding_export.index);
					break;
				}
				case generated::BindingExportKind::GLOBAL_ENUM:
					value = enum_object(generated::ENUMS[binding_export.index]);
					break;
				case generated::BindingExportKind::ENUM_NAMESPACE:
					value = variant_namespace();
					break;
			}
			if (JS_IsException(value) ||
					JS_SetPropertyStr(
							context,
							object.get(),
							binding_export.name,
							value) < 0) {
				if (!JS_IsException(value)) {
					JS_FreeValue(context, value);
				}
				return false;
			}
			export_names.emplace_back(binding_export.name);
		}
		if (!add_reflected_exports(object.get())) {
			return false;
		}
		module_object = object.release();
		return true;
	}

	// Exports every ClassDB class and engine singleton that the generated
	// tables do not know: classes of other GDExtensions and engine API newer
	// than the tables. Only class shells are built here; members are filled
	// on first use (see ensure_class_ready).
	bool add_reflected_exports(JSValueConst object) {
		std::unordered_set<std::string> exported(export_names.begin(), export_names.end());
		std::vector<std::string> reflected_names;
		std::string error;
		std::vector<std::string> singletons;
		if (!reflect_singleton_list(singletons, error)) {
			warn("could not list Godot singletons: " + error);
			singletons.clear();
		}
		std::sort(singletons.begin(), singletons.end());
		for (const std::string &name : singletons) {
			if (exported.count(name) > 0) {
				continue;
			}
			JSValue value = named_singleton_object(name.c_str());
			if (JS_IsException(value)) {
				warn("could not export Godot singleton " + name + ": " + exception_text(context));
				continue;
			}
			if (JS_IsNull(value)) {
				continue;
			}
			if (!define_own_value(object, name.c_str(), value)) {
				return false;
			}
			exported.insert(name);
			reflected_names.push_back(name);
		}
		std::vector<std::string> classes;
		if (!reflect_class_list(classes, error)) {
			warn("could not list Godot classes: " + error);
			classes.clear();
		}
		std::sort(classes.begin(), classes.end());
		for (const std::string &name : classes) {
			const std::optional<std::uint32_t> class_index = register_dynamic_class(name, error);
			if (!class_index.has_value()) {
				warn("could not export Godot class " + name + ": " + error);
				continue;
			}
			if (exported.count(name) > 0) {
				continue;
			}
			if (!define_own_value(
						object,
						name.c_str(),
						JS_DupValue(context, class_constructors[*class_index]))) {
				return false;
			}
			exported.insert(name);
			reflected_names.push_back(name);
		}
		export_names.insert(export_names.end(), reflected_names.begin(), reflected_names.end());
		return true;
	}

	static bool engine_is_newer_than_generated_tables() {
		GDExtensionGodotVersion running{};
		godot::gdextension_interface::get_godot_version(&running);
		unsigned int major = 0;
		unsigned int minor = 0;
		unsigned int patch = 0;
		if (std::sscanf(generated::GODOT_API_VERSION, "%u.%u.%u", &major, &minor, &patch) < 2) {
			return true;
		}
		if (running.major != major) {
			return running.major > major;
		}
		if (running.minor != minor) {
			return running.minor > minor;
		}
		return running.patch > patch;
	}

	// Vue's reactive()/ref()/readonly() return an object unchanged when it
	// (or its prototype chain) has `__v_skip: true` - the marker of
	// markRaw(). Godot wrappers must stay raw: a reactive Proxy is not a
	// Godot receiver, so native calls through it would fail.
	bool mark_vue_raw(JSValueConst prototype) const {
		return JS_DefinePropertyValueStr(context, prototype, "__v_skip", JS_TRUE, 0) >= 0;
	}

	bool install(JSContext *install_context, std::string &error) {
		if (installed) {
			error = "Godot binding was installed more than once";
			return false;
		}
		context = install_context;
		runtime = JS_GetRuntime(context);
		owner_thread = std::this_thread::get_id();
		shutting_down = false;
		editor_hint_cache.reset();
		register_context(context, this);

		ScopedJSValue global(context, JS_GetGlobalObject(context));
		weak_reference_constructor = JS_GetPropertyStr(context, global.get(), "WeakRef");
		if (JS_IsException(global.get()) || JS_IsException(weak_reference_constructor) ||
				!JS_IsFunction(context, weak_reference_constructor)) {
			error = "QuickJS-ng WeakRef support is required for stable Godot object identity";
			clear_exception(context);
			return false;
		}

		object_class_id = JS_NewClassID(runtime, &object_class_id);
		JSClassDef object_class_definition{};
		object_class_definition.class_name = "GodotObject";
		object_class_definition.finalizer = object_finalizer;
		if (JS_NewClass(runtime, object_class_id, &object_class_definition) < 0) {
			error = "QuickJS-ng could not register the Godot Object wrapper class";
			return false;
		}

		constructor_class_id = JS_NewClassID(runtime, &constructor_class_id);
		static JSClassExoticMethods constructor_exotic_methods{};
		constructor_exotic_methods.get_own_property = constructor_get_own_property;
		JSClassDef constructor_class_definition{};
		constructor_class_definition.class_name = "GodotClass";
		constructor_class_definition.call = js_class_call;
		constructor_class_definition.exotic = &constructor_exotic_methods;
		if (JS_NewClass(runtime, constructor_class_id, &constructor_class_definition) < 0) {
			error = "QuickJS-ng could not register the Godot class constructor class";
			return false;
		}
		lazy_prototype_class_id = JS_NewClassID(runtime, &lazy_prototype_class_id);
		static JSClassExoticMethods lazy_prototype_exotic_methods{};
		lazy_prototype_exotic_methods.get_own_property = lazy_prototype_get_own_property;
		JSClassDef lazy_prototype_definition{};
		lazy_prototype_definition.class_name = "GodotLazyPrototype";
		lazy_prototype_definition.finalizer = lazy_prototype_finalizer;
		lazy_prototype_definition.exotic = &lazy_prototype_exotic_methods;
		if (JS_NewClass(runtime, lazy_prototype_class_id, &lazy_prototype_definition) < 0) {
			error = "QuickJS-ng could not register the Godot lazy prototype class";
			return false;
		}
		ScopedJSValue function_constructor(
				context,
				JS_GetPropertyStr(context, global.get(), "Function"));
		function_prototype = JS_IsException(function_constructor.get())
				? JS_EXCEPTION
				: JS_GetPropertyStr(context, function_constructor.get(), "prototype");
		if (JS_IsException(function_prototype) || !JS_IsObject(function_prototype)) {
			error = "QuickJS-ng Function.prototype is unavailable";
			clear_exception(context);
			function_prototype = JS_UNDEFINED;
			return false;
		}
		supplement_generated_classes = engine_is_newer_than_generated_tables();
		resolve_object_method_binds();
		generated_method_states.resize(generated::METHODS_COUNT);
		generated_property_states.resize(generated::PROPERTIES_COUNT);
		builtin_member_names.resize(generated::BUILTIN_MEMBERS_COUNT);
		generated_argument_types.assign(generated::ARGUMENTS_COUNT, ArgumentType{});
		utility_states.assign(generated::UTILITIES_COUNT, UtilityState{});
		string_conversions.resize(STRING_CONVERSION_SLOTS);
		generated_class_tags.assign(generated::CLASSES_COUNT, nullptr);
		generated_class_tag_resolved.assign(generated::CLASSES_COUNT, 0U);
		variant_internal_getters.clear();
		if (godot::gdextension_interface::variant_get_ptr_internal_getter != nullptr) {
			variant_internal_getters.resize(static_cast<std::size_t>(godot::Variant::VARIANT_MAX), nullptr);
			for (int type = 1; type < static_cast<int>(godot::Variant::VARIANT_MAX); ++type) {
				variant_internal_getters[static_cast<std::size_t>(type)] =
						godot::gdextension_interface::variant_get_ptr_internal_getter(
								static_cast<GDExtensionVariantType>(type));
			}
		}
		class_members_ready.assign(generated::CLASSES_COUNT, 0U);

		builtin_class_ids.resize(generated::BUILTINS_COUNT);
		class_prototypes.assign(generated::CLASSES_COUNT, JS_UNDEFINED);
		class_constructors.assign(generated::CLASSES_COUNT, JS_UNDEFINED);
		builtin_prototypes.assign(generated::BUILTINS_COUNT, JS_UNDEFINED);
		builtin_constructors.assign(generated::BUILTINS_COUNT, JS_UNDEFINED);
		for (std::uint32_t index = 0; index < generated::BUILTINS_COUNT; ++index) {
			JSClassID class_id = 0;
			class_id = JS_NewClassID(runtime, &class_id);
			static JSClassExoticMethods variant_exotic_methods{
				variant_get_own_property,
				variant_get_own_property_names,
				nullptr,
				variant_define_own_property,
				nullptr,
				nullptr,
				nullptr,
			};
			JSClassDef variant_class{};
			variant_class.class_name = "GodotVariant";
			variant_class.finalizer = variant_finalizer;
			variant_class.exotic = &variant_exotic_methods;
			if (JS_NewClass(runtime, class_id, &variant_class) < 0) {
				error = "QuickJS-ng could not register a Godot Variant wrapper class";
				return false;
			}
			builtin_class_ids[index] = class_id;
			builtin_index_by_class_id.emplace(class_id, index);
		}

		std::vector<bool> building(generated::CLASSES_COUNT, false);
		for (std::uint32_t index = 0; index < generated::CLASSES_COUNT; ++index) {
			if (!build_class(index, building)) {
				error = "Could not build generated Godot class " +
						std::string(generated::CLASSES[index].name) + ": " +
						exception_text(context);
				return false;
			}
		}
		const auto object_class = class_index_by_name.find("Object");
		if (object_class == class_index_by_name.end()) {
			error = "Generated Godot metadata does not contain Object";
			return false;
		}
		JS_SetClassProto(
				context,
				object_class_id,
				JS_DupValue(context, class_prototypes[object_class->second]));
		if (!mark_vue_raw(class_prototypes[object_class->second])) {
			error = "Could not mark Godot Object wrappers as raw: " + exception_text(context);
			return false;
		}

		for (std::uint32_t index = 0; index < generated::BUILTINS_COUNT; ++index) {
			if (!build_builtin(index) || !mark_vue_raw(builtin_prototypes[index])) {
				error = "Could not build generated Godot builtin " +
						std::string(generated::BUILTINS[index].name) + ": " +
						exception_text(context);
				return false;
			}
		}
		if (!create_module_object()) {
			error = "Could not construct the generated godot module: " +
					exception_text(context);
			return false;
		}
		installed = true;
		return true;
	}

	static int es_module_init(JSContext *module_context, JSModuleDef *module) {
		Impl *binding = from_context(module_context);
		if (binding == nullptr || JS_IsUndefined(binding->module_object)) {
			JS_ThrowInternalError(module_context, "Godot module state is unavailable");
			return -1;
		}
		for (const std::string &export_name : binding->export_names) {
			const char *name = export_name.c_str();
			JSValue value = JS_GetPropertyStr(module_context, binding->module_object, name);
			if (JS_IsException(value) ||
					JS_SetModuleExport(module_context, module, name, value) < 0) {
				if (!JS_IsException(value)) {
					JS_FreeValue(module_context, value);
				}
				return -1;
			}
		}
		return 0;
	}

	JSModuleDef *load_es_module(JSContext *module_context) {
		JSModuleDef *module = JS_NewCModule(module_context, "godot", es_module_init);
		if (module == nullptr) {
			return nullptr;
		}
		for (const std::string &export_name : export_names) {
			if (JS_AddModuleExport(module_context, module, export_name.c_str()) < 0) {
				return nullptr;
			}
		}
		return module;
	}

	void callback_destroyed(const std::shared_ptr<CallbackRoot> &root) {
		if (root == nullptr || !root->active) {
			return;
		}
		if (root->waiting_calls > 0) {
			root->callable_gone = true;
			return;
		}
		if (in_wrapper_finalizer) {
			deferred_callback_releases.push_back(root);
			return;
		}
		root->release(context);
	}

	// Finalizers must not touch other values, so they leave the wrapper
	// entries and callbacks of the freed values here. A callback keeps
	// everything that its function refers to alive.
	void release_finalized() noexcept {
		if (context == nullptr) {
			return;
		}
		for (std::shared_ptr<CallbackRoot> &root : released_elsewhere->take()) {
			deferred_callback_releases.push_back(std::move(root));
		}
		while (!deferred_object_entries.empty() || !deferred_callback_releases.empty()) {
			// Freeing runs more finalizers, which add to the lists.
			const std::vector<DeferredObjectEntry> entries = std::move(deferred_object_entries);
			deferred_object_entries.clear();
			for (const DeferredObjectEntry &entry : entries) {
				const auto iterator = object_wrappers.find(entry.object_id);
				if (iterator != object_wrappers.end() &&
						iterator->second.serial == entry.serial) {
					JS_FreeValue(context, iterator->second.weak_reference);
					object_wrappers.erase(iterator);
				}
			}
			const std::vector<std::shared_ptr<CallbackRoot>> roots =
					std::move(deferred_callback_releases);
			deferred_callback_releases.clear();
			for (const std::shared_ptr<CallbackRoot> &root : roots) {
				root->release(context);
			}
		}
	}

	void prune_container_wrappers() {
		for (auto iterator = container_wrappers.begin();
				iterator != container_wrappers.end();) {
			ScopedJSValue existing(
					context,
					dereference_weak_reference(iterator->weak_reference));
			if (JS_IsException(existing.get())) {
				clear_exception(context);
				++iterator;
				continue;
			}
			if (JS_IsUndefined(existing.get())) {
				JS_FreeValue(context, iterator->weak_reference);
				iterator = container_wrappers.erase(iterator);
			} else {
				++iterator;
			}
		}
		container_wrappers_prune_size =
				std::max<std::size_t>(64U, container_wrappers.size() * 2U);
	}

	void prune_callback_roots() {
		callback_roots.erase(
				std::remove_if(
						callback_roots.begin(),
						callback_roots.end(),
						[](const std::weak_ptr<CallbackRoot> &root) {
							const std::shared_ptr<CallbackRoot> locked = root.lock();
							return locked == nullptr || !locked->active;
						}),
				callback_roots.end());
		callback_roots_prune_size =
				std::max<std::size_t>(64U, callback_roots.size() * 2U);
	}

	// The tables are walked only once they have doubled.
	void after_frame() noexcept {
		if (context == nullptr) {
			return;
		}
		release_finalized();
		release_lazy_prototypes();
		if (container_wrappers.size() >= container_wrappers_prune_size) {
			prune_container_wrappers();
		}
		if (callback_roots.size() >= callback_roots_prune_size) {
			prune_callback_roots();
		}
	}

	void after_garbage_collection() noexcept {
		if (context == nullptr) {
			return;
		}
		release_finalized();
		prune_signal_connections();
		prune_container_wrappers();
		prune_callback_roots();
		release_finalized();
	}

	void shutdown(JSContext *shutdown_context) noexcept {
		if (context == nullptr) {
			return;
		}
		shutting_down = true;
		disconnect_signal_connections();
		for (const std::weak_ptr<CallbackRoot> &weak_root : callback_roots) {
			const std::shared_ptr<CallbackRoot> root = weak_root.lock();
			if (root != nullptr) {
				root->release(shutdown_context);
			}
		}
		callback_roots.clear();
		for (const std::shared_ptr<CallbackRoot> &root : deferred_callback_releases) {
			root->release(shutdown_context);
		}
		deferred_callback_releases.clear();
		released_elsewhere->close();
		for (auto &entry : object_wrappers) {
			JS_FreeValue(shutdown_context, entry.second.weak_reference);
		}
		object_wrappers.clear();
		for (WeakContainerEntry &entry : container_wrappers) {
			JS_FreeValue(shutdown_context, entry.weak_reference);
		}
		container_wrappers.clear();
		deferred_object_entries.clear();

		JS_FreeValue(shutdown_context, module_object);
		module_object = JS_UNDEFINED;
		for (JSValue &value : class_constructors) {
			JS_FreeValue(shutdown_context, value);
			value = JS_UNDEFINED;
		}
		for (JSValue &value : class_prototypes) {
			JS_FreeValue(shutdown_context, value);
			value = JS_UNDEFINED;
		}
		for (JSValue &value : builtin_constructors) {
			JS_FreeValue(shutdown_context, value);
			value = JS_UNDEFINED;
		}
		for (JSValue &value : builtin_prototypes) {
			JS_FreeValue(shutdown_context, value);
			value = JS_UNDEFINED;
		}
		class_index_by_prototype.clear();
		generated_method_states.clear();
		generated_property_states.clear();
		builtin_member_names.clear();
		generated_argument_types.clear();
		utility_states.clear();
		clear_string_conversions(shutdown_context);
		string_conversions.clear();
		generated_class_tags.clear();
		generated_class_tag_resolved.clear();
		JS_FreeValue(shutdown_context, function_prototype);
		function_prototype = JS_UNDEFINED;
		JS_FreeValue(shutdown_context, weak_reference_constructor);
		weak_reference_constructor = JS_UNDEFINED;
		unregister_context(context);
		context = nullptr;
		runtime = nullptr;
		installed = false;
	}
};

std::mutex GodotBinding::Impl::context_bindings_mutex;
std::unordered_map<JSContext *, GodotBinding::Impl *>
		GodotBinding::Impl::context_bindings;
std::atomic_uint64_t GodotBinding::Impl::context_bindings_generation = 1;

GodotBinding::Impl::JavaScriptCallable::~JavaScriptCallable() {
	if (root == nullptr) {
		return;
	}
	if (std::this_thread::get_id() != root->owner_thread) {
		const std::shared_ptr<ReleasedElsewhere> released = root->released_elsewhere;
		released->add(std::move(root));
	} else if (root->binding != nullptr) {
		root->binding->callback_destroyed(root);
	}
}

std::uint32_t GodotBinding::Impl::JavaScriptCallable::hash() const {
	const std::uint64_t serial = root == nullptr ? 0 : root->serial;
	return static_cast<std::uint32_t>(serial ^ (serial >> 32U));
}

godot::String GodotBinding::Impl::JavaScriptCallable::get_as_text() const {
	return godot::String("JavaScriptCallable#") +
			godot::String::num_int64(root == nullptr ? 0 : root->serial);
}

godot::CallableCustom::CompareEqualFunc
GodotBinding::Impl::JavaScriptCallable::get_compare_equal_func() const {
	return equal;
}

godot::CallableCustom::CompareLessFunc
GodotBinding::Impl::JavaScriptCallable::get_compare_less_func() const {
	return less;
}

bool GodotBinding::Impl::JavaScriptCallable::is_valid() const {
	return root != nullptr && root->is_usable();
}

godot::ObjectID GodotBinding::Impl::JavaScriptCallable::get_object() const {
	return godot::ObjectID(root == nullptr ? 0 : root->target_object_id);
}

int GodotBinding::Impl::JavaScriptCallable::get_argument_count(bool &valid) const {
	valid = root != nullptr && root->active;
	return root == nullptr ? 0 : root->argument_count;
}

void GodotBinding::Impl::JavaScriptCallable::call(
		const godot::Variant **arguments,
		int argument_count,
		godot::Variant &return_value,
		GDExtensionCallError &call_error) const {
	call_error = {};
	if (!is_valid()) {
		call_error.error = GDEXTENSION_CALL_ERROR_INSTANCE_IS_NULL;
		return;
	}
	call_root(root, arguments, argument_count, return_value, call_error);
}

void GodotBinding::Impl::call_root(
		const std::shared_ptr<CallbackRoot> &root,
		const godot::Variant **arguments,
		int argument_count,
		godot::Variant &return_value,
		GDExtensionCallError &call_error) {
	Impl *binding = root->binding;
	if (std::this_thread::get_id() != binding->owner_thread) {
		binding->console_sink.write(
				{ ConsoleLevel::ERROR,
						"<godot-callback>",
						"Rejected JavaScript callback on a thread other than its owning runtime thread" });
		call_error.error = GDEXTENSION_CALL_ERROR_INVALID_METHOD;
		return;
	}
	if (binding->call_boundary != nullptr && binding->call_boundary->calls_wait()) {
		++root->waiting_calls;
		std::vector<godot::Variant> values;
		for (int index = 0; index < argument_count; ++index) {
			values.push_back(*arguments[index]);
		}
		binding->call_boundary->postpone([root, values = std::move(values)] {
			if (root->is_usable()) {
				std::vector<const godot::Variant *> pointers;
				for (const godot::Variant &value : values) {
					pointers.push_back(&value);
				}
				godot::Variant ignored;
				GDExtensionCallError error{};
				call_root(root, pointers.data(), static_cast<int>(pointers.size()), ignored, error);
			}
			if (--root->waiting_calls == 0 && root->callable_gone && root->binding != nullptr) {
				root->binding->callback_destroyed(root);
			}
		});
		return;
	}
	// Ends last: the Promise jobs run after the result is converted.
	const JavaScriptCallScope call_scope(binding->call_boundary, root->call_moment());
	std::vector<JSValue> javascript_arguments;
	javascript_arguments.reserve(static_cast<std::size_t>(argument_count));
	for (int index = 0; index < argument_count; ++index) {
		JSValue converted = binding->from_variant(*arguments[index]);
		if (JS_IsException(converted)) {
			for (JSValue value : javascript_arguments) {
				JS_FreeValue(binding->context, value);
			}
			const std::string message = binding->exception_text(binding->context);
			binding->console_sink.write(
					{ ConsoleLevel::ERROR,
							"<godot-callback>",
							"Could not convert callback argument " + std::to_string(index) +
									": " + message });
			call_error.error = GDEXTENSION_CALL_ERROR_INVALID_ARGUMENT;
			call_error.argument = index;
			return;
		}
		javascript_arguments.push_back(converted);
	}
	std::optional<JavaScriptReentryScope> reentry;
	reentry.emplace(binding->execution_budget);
	ScopedJSValue result(
			binding->context,
			JS_Call(
					binding->context,
					root->function,
					root->target,
					argument_count,
					javascript_arguments.data()));
	reentry.reset();
	for (JSValue value : javascript_arguments) {
		JS_FreeValue(binding->context, value);
	}
	if (JS_IsException(result.get())) {
		const std::string message = binding->exception_text(binding->context);
		binding->console_sink.write(
				{ ConsoleLevel::ERROR,
						"<godot-callback>",
						"JavaScript exception crossed a Godot callback boundary: " + message });
		call_error.error = GDEXTENSION_CALL_ERROR_INVALID_METHOD;
		return;
	}
	std::string conversion_error;
	if (!binding->to_variant(
				binding->context,
				result.get(),
				"Variant",
				return_value,
				conversion_error)) {
		binding->clear_exception(binding->context);
		binding->console_sink.write(
				{ ConsoleLevel::ERROR,
						"<godot-callback>",
						"Could not convert JavaScript callback result to Variant: " +
								conversion_error });
		call_error.error = GDEXTENSION_CALL_ERROR_INVALID_ARGUMENT;
		call_error.argument = -1;
	}
}

bool GodotBinding::Impl::JavaScriptCallable::equal(
		const godot::CallableCustom *left,
		const godot::CallableCustom *right) {
	const auto *left_callable = static_cast<const JavaScriptCallable *>(left);
	const auto *right_callable = static_cast<const JavaScriptCallable *>(right);
	return left_callable->root != nullptr && right_callable->root != nullptr &&
			left_callable->root->serial == right_callable->root->serial;
}

bool GodotBinding::Impl::JavaScriptCallable::less(
		const godot::CallableCustom *left,
		const godot::CallableCustom *right) {
	const auto *left_callable = static_cast<const JavaScriptCallable *>(left);
	const auto *right_callable = static_cast<const JavaScriptCallable *>(right);
	const std::uint64_t left_serial = left_callable->root == nullptr
			? 0
			: left_callable->root->serial;
	const std::uint64_t right_serial = right_callable->root == nullptr
			? 0
			: right_callable->root->serial;
	return left_serial < right_serial;
}

GodotBinding::GodotBinding(ConsoleSink &console_sink) :
		impl(std::make_unique<Impl>(console_sink)) {
}

GodotBinding::~GodotBinding() = default;

bool GodotBinding::supports_module(const std::string &specifier) const noexcept {
	return specifier == "godot";
}

bool GodotBinding::install(JSContext *context, std::string &error) {
	return impl->install(context, error);
}

JSModuleDef *GodotBinding::load_es_module(
		JSContext *context,
		const std::string &specifier) {
	if (specifier != "godot") {
		JS_ThrowReferenceError(context, "Unknown Godot binding module '%s'", specifier.c_str());
		return nullptr;
	}
	return impl->load_es_module(context);
}

JSValue GodotBinding::load_commonjs_module(
		JSContext *context,
		const std::string &specifier) {
	if (specifier != "godot") {
		return JS_ThrowReferenceError(
				context,
				"Unknown Godot binding module '%s'",
				specifier.c_str());
	}
	return JS_DupValue(context, impl->module_object);
}

void GodotBinding::after_garbage_collection(JSContext *) noexcept {
	impl->after_garbage_collection();
}

void GodotBinding::after_frame() noexcept {
	impl->after_frame();
}

void GodotBinding::attach_execution_budget(ExecutionBudget *budget) noexcept {
	impl->execution_budget = budget;
}

void GodotBinding::attach_call_boundary(JavaScriptCallBoundary *boundary) noexcept {
	impl->call_boundary = boundary;
}

void GodotBinding::shutdown(JSContext *context) noexcept {
	impl->shutdown(context);
}

JSValue GodotBinding::construct_script_instance(
		JSValueConst script_class,
		GDExtensionObjectPtr owner,
		std::uint64_t owner_id) {
	return impl == nullptr
			? JS_EXCEPTION
			: impl->construct_script_instance(script_class, owner, owner_id);
}

JSValue GodotBinding::variant_to_javascript(const godot::Variant &value) {
	return impl == nullptr ? JS_EXCEPTION : impl->from_variant(value);
}

bool GodotBinding::javascript_to_variant(
		JSValueConst value,
		const std::string &expected_type,
		godot::Variant &result,
		std::string &error) {
	if (impl == nullptr || impl->context == nullptr) {
		error = "Godot binding is not installed";
		return false;
	}
	return impl->to_variant(
			impl->context,
			value,
			expected_type,
			result,
			error);
}

bool GodotBinding::script_base_class(
		JSValueConst script_class,
		std::string &base_class,
		std::string &error) const {
	if (impl == nullptr) {
		error = "Godot binding is unavailable";
		return false;
	}
	return impl->script_base_class(script_class, base_class, error);
}

bool GodotBinding::is_godot_class_prototype(JSValueConst value) const {
	return impl != nullptr && impl->is_godot_class_prototype(value);
}

const std::vector<std::string> &GodotBinding::feature_names() const noexcept {
	static const std::vector<std::string> names{
		"godot-binding",
		"godot-variant-bridge",
	};
	return names;
}

std::size_t GodotBinding::live_wrapper_count() {
	return live_wrappers.load(std::memory_order_acquire);
}

std::size_t GodotBinding::live_callback_root_count() {
	return live_callback_roots.load(std::memory_order_acquire);
}

} // namespace godot_js_runtime
