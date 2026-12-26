// The ways to open a decoder, the best one first. One can open and then give no picture, which only shows with a stream.
#pragma once

#include <cstddef>
#include <mutex>
#include <vector>

/// What the decoders of all streams have found out together. Any thread may use it.
class Ways {
	/// So often a way may end without any picture. A damaged stream can be the reason, so once is not enough.
	static constexpr int LIMIT = 2;
	struct Way {
		int failures = 0;
		/// A later one gave pictures where this one gave none. That stays until the app ends.
		bool is_out = false;
	};
	std::mutex lock;
	std::vector<Way> ways;

public:
	explicit Ways(size_t count) :
			ways(count) {}

	/// The first one to try from this one on, or their number when there is none.
	size_t next(size_t from) {
		std::lock_guard<std::mutex> hold(lock);
		while (from < ways.size() && (ways[from].is_out || ways[from].failures >= LIMIT)) {
			from++;
		}
		return from;
	}

	/// A decoder has its first picture.
	void gave_picture(size_t way) {
		std::lock_guard<std::mutex> hold(lock);
		ways[way].failures = 0;
		for (size_t before = 0; before < way; before++) {
			ways[before].is_out |= ways[before].failures >= LIMIT;
		}
	}

	/// A decoder has ended without one.
	void gave_none(size_t way) {
		std::lock_guard<std::mutex> hold(lock);
		ways[way].failures++;
	}

	/// No way is left, so it is the stream.
	void start_again() {
		std::lock_guard<std::mutex> hold(lock);
		for (Way &way : ways) {
			way.failures = 0;
		}
	}
};
