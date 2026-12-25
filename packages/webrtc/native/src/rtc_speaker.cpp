#include "rtc_speaker.h"

#include <godot_cpp/classes/audio_server.hpp>
#include <godot_cpp/core/class_db.hpp>

using namespace godot;

RtcSpeaker::RtcSpeaker() :
		speaker(vgw_speaker_open()) {
	look_at_latency();
}

RtcSpeaker::~RtcSpeaker() {
	vgw_speaker_free(speaker);
}

void RtcSpeaker::close() {
	vgw_speaker_close(speaker);
}

uint64_t RtcSpeaker::start() {
	const uint64_t player = ++newest;
	vgw_speaker_run(speaker, true);
	return player;
}

void RtcSpeaker::stop(uint64_t player) {
	if (player == newest) {
		vgw_speaker_run(speaker, false);
	}
}

void RtcSpeaker::pull(uint64_t player, AudioFrame *frames, int32_t count) {
	static_assert(sizeof(AudioFrame) == 2 * sizeof(float));
	if (player == newest) {
		vgw_speaker_pull(speaker, reinterpret_cast<float *>(frames), count);
	} else {
		std::fill_n(frames, count, AudioFrame{ 0.0f, 0.0f });
	}
}

void RtcSpeaker::set_delay(int64_t milliseconds) {
	delay = int32_t(milliseconds);
	look_at_latency();
}

void RtcSpeaker::look_at_latency() {
	vgw_speaker_delay(speaker, AudioServer::get_singleton()->get_output_latency(), delay);
}

Ref<AudioStreamPlayback> RtcSpeaker::_instantiate_playback() const {
	Ref<RtcPlayback> playback;
	playback.instantiate();
	playback->speaker = Ref<RtcSpeaker>(const_cast<RtcSpeaker *>(this));
	return playback;
}

void RtcSpeaker::_bind_methods() {
	ClassDB::bind_method(D_METHOD("close"), &RtcSpeaker::close);
	ClassDB::bind_method(D_METHOD("set_delay", "milliseconds"), &RtcSpeaker::set_delay);
}

void RtcPlayback::_start(double) {
	if (speaker.is_valid()) {
		player = speaker->start();
		begin_resample();
	}
}

void RtcPlayback::_stop() {
	const uint64_t old = player.exchange(0);
	if (old != 0) {
		speaker->stop(old);
	}
}

int32_t RtcPlayback::_mix_resampled(AudioFrame *frames, int32_t count) {
	speaker->pull(player, frames, count);
	return count;
}
