#include "mic_stream.h"

#include <algorithm>
#include <cstring>

namespace vgd_macos {

namespace {

struct UnfairLock {
	explicit UnfairLock(os_unfair_lock *lock) : lock_(lock) { os_unfair_lock_lock(lock_); }
	~UnfairLock() { os_unfair_lock_unlock(lock_); }
	os_unfair_lock *lock_;
};

} // namespace

MicStream::MicStream(double sample_rate, double block_ms, int capacity) :
		sample_rate_(sample_rate > 0 ? sample_rate : 48000), capacity_(capacity < 1 ? 1 : capacity) {
	blocker_.configure(sample_rate_, block_ms);
	block_frames_ = blocker_.block_frames();
	storage_.assign((size_t)capacity_ * (size_t)block_frames_, 0.0f);
	rms_.assign((size_t)capacity_, 0.0f);
	peak_.assign((size_t)capacity_, 0.0f);
	dropped_before_.assign((size_t)capacity_, 0);
}

bool MicStream::push(const float *const *channels, int channel_count, int frames, bool interleaved) {
	bool queued = false;
	blocker_.push(channels, channel_count, frames, interleaved, [&](const float *mono, int, float rms, float peak) {
		queued = commit(mono, rms, peak) || queued;
	});
	return queued;
}

bool MicStream::mark_bad_format() {
	if (bad_format_) {
		return false;
	}
	bad_format_ = true;
	return true;
}

bool MicStream::commit(const float *mono, float rms, float peak) {
	UnfairLock lock(&lock_);
	if (closed_) {
		return false;
	}
	if (count_ == capacity_) {
		// Full: drop the oldest; the block that is then the oldest (or the
		// next one queued) says so.
		const uint64_t lost = dropped_before_[(size_t)head_] + 1;
		head_ = (head_ + 1) % capacity_;
		count_ -= 1;
		dropped_ += 1;
		if (count_ > 0) {
			dropped_before_[(size_t)head_] += lost;
		} else {
			carry_ += lost;
		}
	}
	const int slot = (head_ + count_) % capacity_;
	std::memcpy(storage_.data() + (size_t)slot * (size_t)block_frames_, mono, sizeof(float) * (size_t)block_frames_);
	rms_[(size_t)slot] = rms;
	peak_[(size_t)slot] = peak;
	dropped_before_[(size_t)slot] = carry_;
	carry_ = 0;
	count_ += 1;
	return true;
}

void MicStream::close() {
	UnfairLock lock(&lock_);
	closed_ = true;
}

bool MicStream::closed() {
	UnfairLock lock(&lock_);
	return closed_;
}

bool MicStream::pop(MicBlock &out) {
	// The copy out is one block: the producer waits at most that long.
	UnfairLock lock(&lock_);
	if (count_ == 0) {
		return false;
	}
	const float *begin = storage_.data() + (size_t)head_ * (size_t)block_frames_;
	out.samples.assign(begin, begin + block_frames_);
	out.sample_rate = sample_rate_;
	out.rms = rms_[(size_t)head_];
	out.peak = peak_[(size_t)head_];
	out.dropped_before = dropped_before_[(size_t)head_];
	head_ = (head_ + 1) % capacity_;
	count_ -= 1;
	return true;
}

uint64_t MicStream::dropped() {
	UnfairLock lock(&lock_);
	return dropped_;
}

int MicStream::queued() {
	UnfairLock lock(&lock_);
	return count_;
}

void MicChain::add_stream(const std::shared_ptr<MicStream> &stream) {
	std::lock_guard<std::mutex> lock(mutex_);
	for (Entry &entry : entries_) {
		if (entry.stream) {
			entry.stream->close();
		}
	}
	entries_.push_back(Entry{ stream, MicEvent() });
}

void MicChain::close_current() {
	std::lock_guard<std::mutex> lock(mutex_);
	for (Entry &entry : entries_) {
		if (entry.stream) {
			entry.stream->close();
		}
	}
}

void MicChain::add_event(const MicEvent &event) {
	std::lock_guard<std::mutex> lock(mutex_);
	for (Entry &entry : entries_) {
		if (entry.stream) {
			entry.stream->close();
		}
	}
	entries_.push_back(Entry{ nullptr, event });
}

bool MicChain::next(Item &out) {
	std::lock_guard<std::mutex> lock(mutex_);
	while (!entries_.empty()) {
		Entry &front = entries_.front();
		if (!front.stream) {
			out.is_event = true;
			out.event = front.event;
			entries_.pop_front();
			return true;
		}
		if (front.stream->pop(out.block)) {
			out.is_event = false;
			return true;
		}
		if (!front.stream->closed()) {
			return false; // the current stream has nothing yet
		}
		if (front.stream->queued() > 0) {
			continue; // a block came in just before the close
		}
		// Closed and read to its end: no block of it can come any more.
		dropped_done_ += front.stream->dropped();
		entries_.pop_front();
	}
	return false;
}

void MicChain::clear() {
	std::lock_guard<std::mutex> lock(mutex_);
	for (Entry &entry : entries_) {
		if (entry.stream) {
			entry.stream->close();
			dropped_done_ += entry.stream->dropped();
		}
	}
	entries_.clear();
}

uint64_t MicChain::dropped() {
	std::lock_guard<std::mutex> lock(mutex_);
	uint64_t total = dropped_done_;
	for (Entry &entry : entries_) {
		if (entry.stream) {
			total += entry.stream->dropped();
		}
	}
	return total;
}

} // namespace vgd_macos
