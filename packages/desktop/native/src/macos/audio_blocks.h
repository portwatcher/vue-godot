// The microphone capture's buffers as blocks of one length: mono (the mean of
// the channels), with the RMS and peak level of each block. Pure C++: the
// capture feeds it from AVAudioEngine's tap thread (through mic_stream.h);
// native/tests/audio_blocks_check.mm feeds it a fake source.
#pragma once

#include <cmath>
#include <cstdint>
#include <vector>

namespace vgd_macos {

class AudioBlocker {
public:
	// Frames per block = round(sample_rate * block_ms / 1000), at least 1.
	// Allocates the block buffer: call it before the producer starts, never
	// while it pushes.
	void configure(double sample_rate, double block_ms);

	// Float samples, non-interleaved (one pointer per channel, as
	// AVAudioPCMBuffer.floatChannelData) or interleaved (channels[0] holds
	// frame-major samples, `channel_count` per frame). `emit(mono, frames,
	// rms, peak)` gets each whole block in order. Allocates nothing: the
	// block buffer was reserved by configure().
	template <typename Emit>
	void push(const float *const *channels, int channel_count, int frames, bool interleaved, Emit &&emit) {
		if (channels == nullptr || channels[0] == nullptr || channel_count < 1 || frames < 1 ||
				pending_.capacity() < (size_t)block_frames_) {
			return;
		}
		const float scale = 1.0f / (float)channel_count;
		for (int frame = 0; frame < frames; frame++) {
			float sum = 0;
			if (interleaved) {
				const float *row = channels[0] + (size_t)frame * channel_count;
				for (int channel = 0; channel < channel_count; channel++) {
					sum += row[channel];
				}
			} else {
				for (int channel = 0; channel < channel_count; channel++) {
					sum += channels[channel][frame];
				}
			}
			pending_.push_back(sum * scale);
			if ((int)pending_.size() == block_frames_) {
				double squares = 0;
				float peak = 0;
				for (float sample : pending_) {
					squares += (double)sample * sample;
					peak = std::fmax(peak, std::fabs(sample));
				}
				emit(pending_.data(), block_frames_, (float)std::sqrt(squares / block_frames_), peak);
				pending_.clear(); // keeps the capacity
			}
		}
	}

	// Drop a partial block.
	void reset();
	int block_frames() const { return block_frames_; }
	double sample_rate() const { return sample_rate_; }

private:
	std::vector<float> pending_;
	int block_frames_ = 960;
	double sample_rate_ = 48000;
};

} // namespace vgd_macos
