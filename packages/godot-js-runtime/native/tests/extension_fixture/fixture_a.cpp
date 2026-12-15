// Test GDExtension "godot_js_runtime_fixture_a": classes that the godot-js-runtime generated
// tables do not know. The stock-extension smoke drives them from
// JavaScript to prove run-time reflection of foreign GDExtension classes.

#include <gdextension_interface.h>

#include <godot_cpp/classes/material.hpp>
#include <godot_cpp/classes/node.hpp>
#include <godot_cpp/classes/ref.hpp>
#include <godot_cpp/classes/ref_counted.hpp>
#include <godot_cpp/classes/texture2d.hpp>
#include <godot_cpp/core/binder_common.hpp>
#include <godot_cpp/core/class_db.hpp>
#include <godot_cpp/core/defs.hpp>
#include <godot_cpp/godot.hpp>
#include <godot_cpp/variant/string.hpp>
#include <godot_cpp/variant/typed_array.hpp>
#include <godot_cpp/variant/variant.hpp>

namespace godot_js_runtime_fixture {

using namespace godot;

class FixtureData : public RefCounted {
	GDCLASS(FixtureData, RefCounted)

	int64_t value = 0;

protected:
	static void _bind_methods() {
		ClassDB::bind_method(D_METHOD("set_value", "value"), &FixtureData::set_value);
		ClassDB::bind_method(D_METHOD("get_value"), &FixtureData::get_value);
		ClassDB::bind_method(D_METHOD("duplicate_data"), &FixtureData::duplicate_data);
		ClassDB::bind_static_method(
				"FixtureData",
				D_METHOD("make", "value"),
				&FixtureData::make);
		ADD_PROPERTY(PropertyInfo(Variant::INT, "value"), "set_value", "get_value");
	}

public:
	void set_value(int64_t new_value) {
		value = new_value;
	}

	int64_t get_value() const {
		return value;
	}

	Ref<FixtureData> duplicate_data() const {
		return make(value);
	}

	static Ref<FixtureData> make(int64_t initial) {
		Ref<FixtureData> data;
		data.instantiate();
		data->set_value(initial);
		return data;
	}
};

class FixtureActor : public Node {
	GDCLASS(FixtureActor, Node)

public:
	enum Mood {
		MOOD_CALM = 0,
		MOOD_HAPPY = 1,
		MOOD_ANGRY = 2,
	};

	static constexpr int64_t MAX_LEVEL = 9;

private:
	String label = "actor";
	int64_t level = 1;
	Mood mood = MOOD_CALM;
	int64_t ping_count = 0;
	Ref<FixtureData> data;
	Ref<Material> skin;
	TypedArray<Texture2D> layers;

protected:
	static void _bind_methods() {
		ClassDB::bind_method(D_METHOD("greet", "name", "suffix"), &FixtureActor::greet, DEFVAL("!"));
		ClassDB::bind_method(D_METHOD("add", "left", "right"), &FixtureActor::add, DEFVAL(10));
		ClassDB::bind_method(D_METHOD("set_label", "label"), &FixtureActor::set_label);
		ClassDB::bind_method(D_METHOD("get_label"), &FixtureActor::get_label);
		ClassDB::bind_method(D_METHOD("set_level", "level"), &FixtureActor::set_level);
		ClassDB::bind_method(D_METHOD("get_level"), &FixtureActor::get_level);
		ClassDB::bind_method(D_METHOD("set_mood", "mood"), &FixtureActor::set_mood);
		ClassDB::bind_method(D_METHOD("get_mood"), &FixtureActor::get_mood);
		ClassDB::bind_method(D_METHOD("get_ping_count"), &FixtureActor::get_ping_count);
		ClassDB::bind_method(D_METHOD("set_data", "data"), &FixtureActor::set_data);
		ClassDB::bind_method(D_METHOD("get_data"), &FixtureActor::get_data);
		ClassDB::bind_method(D_METHOD("set_skin", "skin"), &FixtureActor::set_skin);
		ClassDB::bind_method(D_METHOD("get_skin"), &FixtureActor::get_skin);
		ClassDB::bind_method(D_METHOD("set_layers", "layers"), &FixtureActor::set_layers);
		ClassDB::bind_method(D_METHOD("get_layers"), &FixtureActor::get_layers);
		ClassDB::bind_method(D_METHOD("mirror"), &FixtureActor::mirror);
		ClassDB::bind_method(D_METHOD("is_same_actor", "other"), &FixtureActor::is_same_actor);
		ClassDB::bind_method(D_METHOD("describe_self"), &FixtureActor::describe_self);
		ClassDB::bind_method(D_METHOD("ping", "message"), &FixtureActor::ping);
		ClassDB::bind_static_method(
				"FixtureActor",
				D_METHOD("describe", "value"),
				&FixtureActor::describe);
		ClassDB::bind_vararg_method(
				METHOD_FLAGS_DEFAULT,
				"sum_all",
				&FixtureActor::sum_all,
				MethodInfo("sum_all"));

		ADD_PROPERTY(PropertyInfo(Variant::STRING, "label"), "set_label", "get_label");
		ADD_PROPERTY(PropertyInfo(Variant::INT, "level"), "set_level", "get_level");
		ADD_PROPERTY(
				PropertyInfo(Variant::INT, "mood", PROPERTY_HINT_ENUM, "Calm,Happy,Angry"),
				"set_mood",
				"get_mood");
		ADD_PROPERTY(PropertyInfo(Variant::INT, "ping_count"), "", "get_ping_count");
		ADD_PROPERTY(
				PropertyInfo(
						Variant::OBJECT,
						"data",
						PROPERTY_HINT_RESOURCE_TYPE,
						"FixtureData"),
				"set_data",
				"get_data");
		// Same shape as GeometryInstance3D.material_override: the hint lists
		// classes for the inspector, the setter takes any Material.
		ADD_PROPERTY(
				PropertyInfo(
						Variant::OBJECT,
						"skin",
						PROPERTY_HINT_RESOURCE_TYPE,
						"BaseMaterial3D,ShaderMaterial"),
				"set_skin",
				"get_skin");
		// Same element hint encoding as Font.fallbacks ("24/17:Texture2D").
		ADD_PROPERTY(
				PropertyInfo(
						Variant::ARRAY,
						"layers",
						PROPERTY_HINT_ARRAY_TYPE,
						String::num_int64(Variant::OBJECT) + "/" +
								String::num_int64(PROPERTY_HINT_RESOURCE_TYPE) + ":Texture2D"),
				"set_layers",
				"get_layers");

		ADD_SIGNAL(MethodInfo(
				"pinged",
				PropertyInfo(Variant::STRING, "message"),
				PropertyInfo(Variant::INT, "count")));

		BIND_ENUM_CONSTANT(MOOD_CALM);
		BIND_ENUM_CONSTANT(MOOD_HAPPY);
		BIND_ENUM_CONSTANT(MOOD_ANGRY);
		BIND_CONSTANT(MAX_LEVEL);
	}

public:
	String greet(const String &name, const String &suffix) const {
		return "Hello " + name + suffix;
	}

	int64_t add(int64_t left, int64_t right) const {
		return left + right;
	}

	void set_label(const String &new_label) {
		label = new_label;
	}

	String get_label() const {
		return label;
	}

	void set_level(int64_t new_level) {
		level = new_level > MAX_LEVEL ? MAX_LEVEL : new_level;
	}

	int64_t get_level() const {
		return level;
	}

	void set_mood(Mood new_mood) {
		mood = new_mood;
	}

	Mood get_mood() const {
		return mood;
	}

	int64_t get_ping_count() const {
		return ping_count;
	}

	void set_data(const Ref<FixtureData> &new_data) {
		data = new_data;
	}

	Ref<FixtureData> get_data() const {
		return data;
	}

	void set_skin(const Ref<Material> &new_skin) {
		skin = new_skin;
	}

	Ref<Material> get_skin() const {
		return skin;
	}

	void set_layers(const TypedArray<Texture2D> &new_layers) {
		layers = new_layers;
	}

	TypedArray<Texture2D> get_layers() const {
		return layers;
	}

	FixtureActor *mirror() {
		return this;
	}

	bool is_same_actor(FixtureActor *other) const {
		return other == this;
	}

	String describe_self() const {
		return "native:" + label;
	}

	void ping(const String &message) {
		++ping_count;
		emit_signal("pinged", message, ping_count);
	}

	static String describe(int64_t value) {
		return "fixture:" + String::num_int64(value);
	}

	Variant sum_all(const Variant **arguments, GDExtensionInt argument_count, GDExtensionCallError &error) {
		error.error = GDEXTENSION_CALL_OK;
		int64_t sum = 0;
		for (GDExtensionInt index = 0; index < argument_count; ++index) {
			sum += static_cast<int64_t>(*arguments[index]);
		}
		return sum;
	}
};

class FixtureActorChild : public FixtureActor {
	GDCLASS(FixtureActorChild, FixtureActor)

protected:
	static void _bind_methods() {
		ClassDB::bind_method(D_METHOD("child_only"), &FixtureActorChild::child_only);
	}

public:
	String child_only() const {
		return "child";
	}
};

} // namespace godot_js_runtime_fixture

VARIANT_ENUM_CAST(godot_js_runtime_fixture::FixtureActor::Mood);

namespace {

void initialize_fixture_a(godot::ModuleInitializationLevel level) {
	if (level != godot::MODULE_INITIALIZATION_LEVEL_SCENE) {
		return;
	}
	GDREGISTER_CLASS(godot_js_runtime_fixture::FixtureData);
	GDREGISTER_CLASS(godot_js_runtime_fixture::FixtureActor);
	GDREGISTER_CLASS(godot_js_runtime_fixture::FixtureActorChild);
}

void uninitialize_fixture_a(godot::ModuleInitializationLevel) {
}

} // namespace

extern "C" {

GDExtensionBool GDE_EXPORT godot_js_runtime_fixture_a_init(
		GDExtensionInterfaceGetProcAddress get_proc_address,
		const GDExtensionClassLibraryPtr library,
		GDExtensionInitialization *initialization) {
	godot::GDExtensionBinding::InitObject init(get_proc_address, library, initialization);
	init.register_initializer(initialize_fixture_a);
	init.register_terminator(uninitialize_fixture_a);
	init.set_minimum_library_initialization_level(godot::MODULE_INITIALIZATION_LEVEL_SCENE);
	return init.init();
}

} // extern "C"
