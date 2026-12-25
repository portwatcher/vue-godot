#pragma once

#include "core.h"

#include <godot_cpp/classes/ref_counted.hpp>

/// One peer connection. `src/native.ts` of the package is its only user.
class RtcConnection : public godot::RefCounted {
	GDCLASS(RtcConnection, godot::RefCounted)

	VgwConnection *connection = nullptr;

protected:
	static void _bind_methods();

public:
	RtcConnection();
	~RtcConnection() override;

	/// False when the connection is closed or the text is not a command.
	bool command(const godot::String &json);
	/// A message for a data channel: bytes, or a text in UTF-8.
	void send(int64_t key, bool binary, const godot::PackedByteArray &data);
	/// Everything that happened since the last call. An event is a JSON text, or for a message of a data channel the
	/// key of the channel and then the text or the bytes.
	godot::Array take_events();
	/// Says goodbye to the other side. The object is of no use after this.
	void close();
};
