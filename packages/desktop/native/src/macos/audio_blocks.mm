#include "audio_blocks.h"

#include <cmath>

namespace vgd_macos {

void AudioBlocker::configure(double sample_rate, double block_ms) {
	sample_rate_ = sample_rate > 0 ? sample_rate : 48000;
	const long frames = std::lround(sample_rate_ * (block_ms > 0 ? block_ms : 20) / 1000.0);
	block_frames_ = frames < 1 ? 1 : (int)frames;
	pending_.clear();
	pending_.reserve((size_t)block_frames_ * 2);
}

void AudioBlocker::push(const float *const *channels, int channel_count, int frames,
		const std::function<void(const float *mono, int frames, float rms, float peak)> &emit) {
	if (channels == nullptr || channel_count < 1 || frames < 1) {
		return;
	}
	const float scale = 1.0f / (float)channel_count;
	for (int frame = 0; frame < frames; frame++) {
		float sum = 0;
		for (int channel = 0; channel < channel_count; channel++) {
			sum += channels[channel][frame];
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
			pending_.clear();
		}
	}
}

void AudioBlocker::reset() {
	pending_.clear();
}

} // namespace vgd_macos
