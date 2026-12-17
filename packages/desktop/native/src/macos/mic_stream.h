// The microphone capture between the tap thread and the main thread. Pure
// C++ (native/tests/mic_stream_check.mm runs it with a fake producer, also
// under ThreadSanitizer).
//
// MicStream: one input device's capture (one engine). Its only producer, the
// tap thread, hands it the buffers in the device's own format (float, 16- or
// 32-bit integer; one buffer per channel or interleaved; any channel count),
// cuts them into blocks (AudioBlocker) and queues each in
// a ring of preallocated blocks. When the ring is full the oldest block is
// dropped and counted; the next block that is read says how many were
// dropped right before it. The producer allocates nothing, takes only the
// stream's own short lock (os_unfair_lock) and calls nothing of Godot. After
// close() the stream takes no more blocks: a tap callback of a closed engine
// that is still running adds nothing.
//
// MicChain: what the reader gets, in order: the blocks of a stream, then an
// event (device changed: the next stream follows; device lost or an error:
// the end), then the blocks of the next stream. Events are never dropped.
#pragma once

#include <os/lock.h>

#include <cstdint>
#include <deque>
#include <memory>
#include <mutex>
#include <string>
#include <vector>

#include "audio_blocks.h"

namespace vgd_macos {

struct MicBlock {
	std::vector<float> samples;
	double sample_rate = 0;
	float rms = 0;
	float peak = 0;
	// Blocks dropped right before this one (the queue was full).
	uint64_t dropped_before = 0;
};

struct MicEvent {
	std::string event; // device-changed, device-lost, error
	std::string device;
	double sample_rate = 0;
	int channels = 0;
	int block_frames = 0;
	std::string error;
	int64_t code = 0;
};

enum class MicSamples {
	float32,
	int16,
	int32,
	other, // a format the stream cannot read
};

class MicStream {
public:
	// `capacity`: blocks kept while the reader does not read (at least 1).
	// `channels`: the device's channel count (integer samples are converted
	// through a scratch buffer of that many channels).
	MicStream(double sample_rate, double block_ms, int capacity, int channels = 2);
	MicStream(const MicStream &) = delete;
	MicStream &operator=(const MicStream &) = delete;

	// Producer thread only. Returns true when a block was queued. Float
	// samples go straight in; integer samples are converted in chunks
	// through a preallocated scratch buffer. Allocates nothing.
	bool push(const float *const *channels, int channel_count, int frames, bool interleaved);
	bool push(MicSamples kind, const void *const *channels, int channel_count, int frames, bool interleaved);
	// Producer thread: the buffers cannot be read. True only the first time,
	// and never for a closed stream (the caller reports it once).
	bool mark_bad_format();
	// Unique among all streams of the process (a report from a stream that is
	// no longer the current one is recognised by it).
	uint64_t id() const { return id_; }

	// Any thread: no block is taken after this returns.
	void close();
	bool closed();

	// Reader: the oldest queued block; false when none.
	bool pop(MicBlock &out);
	uint64_t dropped();
	int queued();

	int block_frames() const { return block_frames_; }
	double sample_rate() const { return sample_rate_; }
	int capacity() const { return capacity_; }

private:
	bool commit(const float *mono, float rms, float peak);
	template <typename Sample>
	bool push_integer(const void *const *channels, int channel_count, int frames, bool interleaved, float scale);

	static constexpr int kChunkFrames = 256;

	AudioBlocker blocker_; // the producer's only
	const uint64_t id_;
	const double sample_rate_;
	const int capacity_;
	const int channels_;
	int block_frames_ = 0;
	bool bad_format_ = false; // the producer's only
	std::vector<float> scratch_; // the producer's only: channels_ * kChunkFrames
	std::vector<const float *> scratch_planes_; // the producer's only

	os_unfair_lock lock_ = OS_UNFAIR_LOCK_INIT;
	// Under lock_:
	std::vector<float> storage_; // capacity_ * block_frames_
	std::vector<float> rms_;
	std::vector<float> peak_;
	std::vector<uint64_t> dropped_before_;
	int head_ = 0;
	int count_ = 0;
	uint64_t dropped_ = 0;
	uint64_t carry_ = 0; // dropped with an empty queue left: for the next block
	bool closed_ = false;
};

class MicChain {
public:
	struct Item {
		bool is_event = false;
		MicBlock block;
		MicEvent event;
	};

	// Controller: `stream` follows everything queued so far; the stream before
	// it, if open, is closed.
	void add_stream(const std::shared_ptr<MicStream> &stream);
	// Controller: closes the current stream; no block of it comes after this.
	void close_current();
	// Controller: an event after everything queued so far (closes the current stream).
	void add_event(const MicEvent &event);
	// Reader: the next item in order; false when nothing is ready yet.
	bool next(Item &out);
	// Closes every stream and drops what was not read (stop).
	void clear();
	// Blocks dropped so far in all streams of this chain.
	uint64_t dropped();

private:
	struct Entry {
		std::shared_ptr<MicStream> stream; // null for an event
		MicEvent event;
	};
	std::mutex mutex_;
	std::deque<Entry> entries_;
	uint64_t dropped_done_ = 0; // of streams already read to their end
};

} // namespace vgd_macos
