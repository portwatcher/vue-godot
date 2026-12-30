// Float samples from one thread to one other, without a lock and without memory from the system: the first thread is the
// realtime one of the sound.
#pragma once

#include <algorithm>
#include <atomic>
#include <cstddef>
#include <vector>

namespace vgi {

class SampleRing {
public:
	explicit SampleRing(size_t capacity) :
			samples_(capacity) {}

	/** Drops what does not fit. */
	void write(const float *from, size_t count) {
		const size_t written = written_.load(std::memory_order_relaxed);
		count = std::min(count, samples_.size() - (written - read_.load(std::memory_order_acquire)));
		for (size_t index = 0; index < count; index++) {
			samples_[(written + index) % samples_.size()] = from[index];
		}
		written_.store(written + count, std::memory_order_release);
	}

	size_t read(float *to, size_t count) {
		const size_t read = read_.load(std::memory_order_relaxed);
		count = std::min(count, written_.load(std::memory_order_acquire) - read);
		for (size_t index = 0; index < count; index++) {
			to[index] = samples_[(read + index) % samples_.size()];
		}
		read_.store(read + count, std::memory_order_release);
		return count;
	}

private:
	std::vector<float> samples_;
	std::atomic<size_t> written_{ 0 };
	std::atomic<size_t> read_{ 0 };
};

} // namespace vgi
