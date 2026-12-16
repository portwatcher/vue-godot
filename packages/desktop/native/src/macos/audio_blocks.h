// The microphone capture's buffers as blocks of one length: mono (the mean of
// the channels), with the RMS and peak level of each block. Pure C++: the
// capture feeds it from AVAudioEngine's tap; native/tests/audio_blocks_check.mm
// feeds it a fake source.
#pragma once

#include <cstdint>
#include <functional>
#include <vector>

namespace vgd_macos {

class AudioBlocker {
public:
	// Frames per block = round(sample_rate * block_ms / 1000), at least 1.
	void configure(double sample_rate, double block_ms);
	// Non-interleaved float channels, as AVAudioPCMBuffer.floatChannelData.
	// `emit` gets each whole block in order (mono samples, frames, rms, peak).
	void push(const float *const *channels, int channel_count, int frames,
			const std::function<void(const float *mono, int frames, float rms, float peak)> &emit);
	// Drop a partial block (a device change starts afresh).
	void reset();
	int block_frames() const { return block_frames_; }
	double sample_rate() const { return sample_rate_; }

private:
	std::vector<float> pending_;
	int block_frames_ = 960;
	double sample_rate_ = 48000;
};

} // namespace vgd_macos
