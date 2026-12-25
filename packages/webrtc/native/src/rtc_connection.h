#pragma once

#include "rtc_screen.h"
#include "rtc_speaker.h"

#include <godot_cpp/classes/ref_counted.hpp>

#include <memory>
#include <mutex>

/// Where the microphones of a connection send their sound. They have threads of their own, which can still be at work when
/// the connection closes, and also when its object is gone.
struct RtcListener {
	std::mutex mutex;
	/// Null after the end of the connection.
	VgwConnection *connection = nullptr;
};

/// One peer connection. `src/native.ts` of the package is its only user.
class RtcConnection : public godot::RefCounted {
	GDCLASS(RtcConnection, godot::RefCounted)

	VgwConnection *connection = nullptr;
	std::shared_ptr<RtcListener> listener = std::make_shared<RtcListener>();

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
	/// Gives the media of the line `mid` to a screen or a loudspeaker.
	void show(const godot::String &mid, const godot::Ref<RtcScreen> &screen);
	void play(const godot::String &mid, const godot::Ref<RtcSpeaker> &speaker);
	/// Takes the blocks of a microphone for the line `mid`: `(pcm16, sample_rate)`, one channel, 16 bits for each sample.
	/// Any thread may call it at any time.
	godot::Callable get_microphone(const godot::String &mid);
	/// Says goodbye to the other side. The object is of no use after this.
	void close();
};
