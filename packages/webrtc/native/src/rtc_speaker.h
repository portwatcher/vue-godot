#pragma once

#include "core.h"

#include <godot_cpp/classes/audio_frame.hpp>
#include <godot_cpp/classes/audio_stream.hpp>
#include <godot_cpp/classes/audio_stream_playback_resampled.hpp>

#include <atomic>

/// The sound of one audio track, for an AudioStreamPlayer. Only the player that started last gets it.
class RtcSpeaker : public godot::AudioStream {
	GDCLASS(RtcSpeaker, godot::AudioStream)

	const VgwSpeaker *speaker;
	std::atomic<uint64_t> newest = 0;
	int32_t delay = 0;

protected:
	static void _bind_methods();

public:
	RtcSpeaker();
	~RtcSpeaker() override;

	const VgwSpeaker *get_speaker() const { return speaker; }
	/// The number of a player that starts now.
	uint64_t start();
	void stop(uint64_t player);
	void pull(uint64_t player, godot::AudioFrame *frames, int32_t count);

	/// There is no sound after this.
	void close();
	/// Shortest time that the sound waits for late packets.
	void set_delay(int64_t milliseconds);
	/// Reads the time from Godot to the ear again. Not for each frame: the system can need some time to tell it.
	void look_at_latency();

	godot::Ref<godot::AudioStreamPlayback> _instantiate_playback() const override;
	godot::String _get_stream_name() const override { return "WebRTC"; }
	double _get_length() const override { return 0.0; }
	bool _is_monophonic() const override { return true; }
};

class RtcPlayback : public godot::AudioStreamPlaybackResampled {
	GDCLASS(RtcPlayback, godot::AudioStreamPlaybackResampled)

	std::atomic<uint64_t> player = 0;

protected:
	static void _bind_methods() {}

public:
	godot::Ref<RtcSpeaker> speaker;

	void _start(double from) override;
	void _stop() override;
	bool _is_playing() const override { return player != 0; }
	int32_t _get_loop_count() const override { return 0; }
	double _get_playback_position() const override { return 0.0; }
	void _seek(double) override {}
	int32_t _mix_resampled(godot::AudioFrame *frames, int32_t count) override;
	float _get_stream_sampling_rate() const override { return 48000.0f; }
	~RtcPlayback() override { _stop(); }
};
