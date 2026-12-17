#include "audio_blocks.h"

namespace vgd_macos {

void AudioBlocker::configure(double sample_rate, double block_ms) {
	sample_rate_ = sample_rate > 0 ? sample_rate : 48000;
	const long frames = std::lround(sample_rate_ * (block_ms > 0 ? block_ms : 20) / 1000.0);
	block_frames_ = frames < 1 ? 1 : (int)frames;
	pending_.clear();
	pending_.reserve((size_t)block_frames_);
}

void AudioBlocker::reset() {
	pending_.clear();
}

} // namespace vgd_macos
