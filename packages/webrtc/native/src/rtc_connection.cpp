#include "rtc_connection.h"

#include <godot_cpp/core/class_db.hpp>
#include <godot_cpp/variant/packed_byte_array.hpp>

#include <cstring>

using namespace godot;

RtcConnection::RtcConnection() :
		connection(vgw_open()) {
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

void RtcConnection::speak(const PackedByteArray &pcm16, int64_t sample_rate, const String &mid) {
	const CharString name = mid.utf8();
	if (connection && sample_rate > 0) {
		vgw_speak(connection, reinterpret_cast<const uint8_t *>(name.get_data()), name.length(), pcm16.ptr(), pcm16.size() / 2, uint32_t(sample_rate));
	}
}

Callable RtcConnection::get_microphone(const String &mid) {
	return Callable(this, "speak").bind(mid);
}

void RtcConnection::close() {
	if (connection) {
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
	ClassDB::bind_method(D_METHOD("speak", "pcm16", "sample_rate", "mid"), &RtcConnection::speak);
	ClassDB::bind_method(D_METHOD("get_microphone", "mid"), &RtcConnection::get_microphone);
	ClassDB::bind_method(D_METHOD("close"), &RtcConnection::close);
}
