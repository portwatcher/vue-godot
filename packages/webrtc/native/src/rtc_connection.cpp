#include "rtc_connection.h"

#include <godot_cpp/core/class_db.hpp>
#include <godot_cpp/variant/callable_custom.hpp>
#include <godot_cpp/variant/packed_byte_array.hpp>

#include <cstring>
#include <functional>

using namespace godot;

namespace {

/// Not a method of the connection: a Callable of an object does not keep it, and it can go while another thread is inside.
class Microphone : public CallableCustom {
	const std::shared_ptr<RtcListener> listener;
	const CharString mid;

	static bool is_same(const CallableCustom *a, const CallableCustom *b) { return a == b; }
	static bool is_less(const CallableCustom *a, const CallableCustom *b) { return std::less<>()(a, b); }

public:
	Microphone(const std::shared_ptr<RtcListener> &listener, const String &mid) :
			listener(listener), mid(mid.utf8()) {}

	uint32_t hash() const override { return uint32_t(std::hash<const void *>()(this)); }
	String get_as_text() const override { return "RtcConnection.microphone"; }
	CompareEqualFunc get_compare_equal_func() const override { return is_same; }
	CompareLessFunc get_compare_less_func() const override { return is_less; }
	ObjectID get_object() const override { return ObjectID(); }

	bool is_valid() const override {
		const std::lock_guard lock(listener->mutex);
		return listener->connection != nullptr;
	}

	void call(const Variant **arguments, int count, Variant &, GDExtensionCallError &error) const override {
		if (count != 2) {
			error.error = count < 2 ? GDEXTENSION_CALL_ERROR_TOO_FEW_ARGUMENTS : GDEXTENSION_CALL_ERROR_TOO_MANY_ARGUMENTS;
			error.expected = 2;
			return;
		}
		if (arguments[0]->get_type() != Variant::PACKED_BYTE_ARRAY) {
			error.error = GDEXTENSION_CALL_ERROR_INVALID_ARGUMENT;
			error.argument = 0;
			error.expected = Variant::PACKED_BYTE_ARRAY;
			return;
		}
		error.error = GDEXTENSION_CALL_OK;
		const PackedByteArray pcm16 = *arguments[0];
		const int64_t rate = *arguments[1];
		// `close()` waits meanwhile. This only puts a copy into a queue.
		const std::lock_guard lock(listener->mutex);
		if (listener->connection && rate > 0) {
			vgw_speak(listener->connection, reinterpret_cast<const uint8_t *>(mid.get_data()), mid.length(), pcm16.ptr(), pcm16.size() / 2, uint32_t(rate));
		}
	}
};

} // namespace

RtcConnection::RtcConnection() :
		connection(vgw_open()) {
	listener->connection = connection;
}

RtcConnection::~RtcConnection() {
	close();
}

bool RtcConnection::command(const String &json) {
	if (!connection) {
		return false;
	}
	const CharString text = json.utf8();
	return vgw_command(connection, reinterpret_cast<const uint8_t *>(text.get_data()), text.length());
}

void RtcConnection::send(int64_t key, bool binary, const PackedByteArray &data) {
	if (connection) {
		vgw_send(connection, uint32_t(key), binary, data.ptr(), data.size());
	}
}

Array RtcConnection::take_events() {
	Array events;
	VgwEvent event;
	while (connection && vgw_next(connection, &event)) {
		if (event.kind != 0) {
			events.push_back(event.key);
			events.push_back(event.kind == 2);
		}
		// A String ends at a NUL and drops a byte order mark at its start, so such texts go as bytes too.
		bool special = event.length > 0 && std::memchr(event.data, 0, event.length);
		special = special || (event.length > 2 && std::memcmp(event.data, "\xef\xbb\xbf", 3) == 0);
		if (event.kind == 2 || special) {
			PackedByteArray bytes;
			bytes.resize(event.length);
			if (event.length > 0) {
				std::memcpy(bytes.ptrw(), event.data, event.length);
			}
			events.push_back(bytes);
		} else {
			events.push_back(String::utf8(reinterpret_cast<const char *>(event.data), event.length));
		}
	}
	return events;
}

void RtcConnection::show(const String &mid, const Ref<RtcScreen> &screen) {
	const CharString name = mid.utf8();
	if (connection && screen.is_valid() && screen->get_screen()) {
		vgw_show(connection, reinterpret_cast<const uint8_t *>(name.get_data()), name.length(), screen->get_screen());
	}
}

void RtcConnection::play(const String &mid, const Ref<RtcSpeaker> &speaker) {
	const CharString name = mid.utf8();
	if (connection && speaker.is_valid()) {
		vgw_play(connection, reinterpret_cast<const uint8_t *>(name.get_data()), name.length(), speaker->get_speaker());
	}
}

Callable RtcConnection::get_microphone(const String &mid) {
	return Callable(memnew(Microphone(listener, mid)));
}

void RtcConnection::close() {
	if (connection) {
		{
			const std::lock_guard lock(listener->mutex);
			listener->connection = nullptr;
		}
		vgw_close(connection);
		connection = nullptr;
	}
}

void RtcConnection::_bind_methods() {
	ClassDB::bind_method(D_METHOD("command", "json"), &RtcConnection::command);
	ClassDB::bind_method(D_METHOD("send", "key", "binary", "data"), &RtcConnection::send);
	ClassDB::bind_method(D_METHOD("take_events"), &RtcConnection::take_events);
	ClassDB::bind_method(D_METHOD("show", "mid", "screen"), &RtcConnection::show);
	ClassDB::bind_method(D_METHOD("play", "mid", "speaker"), &RtcConnection::play);
	ClassDB::bind_method(D_METHOD("get_microphone", "mid"), &RtcConnection::get_microphone);
	ClassDB::bind_method(D_METHOD("close"), &RtcConnection::close);
}
