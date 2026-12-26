// What a decoder has to do with a stream, also with a damaged one. Each system has a program for it in this folder.
#pragma once

#include "../src/h264.h"
#include "../src/video_decoder.h"

#include <atomic>
#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <thread>
#include <vector>

using Bytes = std::vector<uint8_t>;

/// The NAL units of each picture, without start codes. A key frame begins with its sequence and picture parameters.
using Unit = std::vector<Bytes>;

/// What an encoder has made. The large ones can be missing.
struct Streams {
	/// 20 pictures of 640 x 360, and 20 of 320 x 180.
	std::vector<Unit> stream, other;
	/// Two of 4096 x 2304, and one of 8192 x 4320.
	std::vector<Unit> large, huge;
};

static std::atomic<int> pictures = 0;
static std::atomic<int> failures = 0;
static std::atomic<uint32_t> last_width = 0;
static std::atomic<bool> is_open = false;
static std::atomic<int> late = 0;

/// Of one decoder, for a test with several at the same time. The others have none.
struct VgwOutput {
	mutable std::atomic<int> pictures = 0, failures = 0;
};

void vgw_decoded(const VgwOutput *output, void *image, int64_t, uint32_t width, uint32_t) {
	if (output) {
		(image ? output->pictures : output->failures)++;
		if (image) {
			system_decoder()->release(image);
		}
		return;
	}
	late += !is_open;
	if (image) {
		pictures++;
		last_width = width;
		system_decoder()->release(image);
	} else {
		failures++;
	}
}

static void check(bool is_right, const char *what) {
	printf("%s %s: %d pictures, %d failures, width %u\n", is_right ? "ok" : "FAILED", what, pictures.load(), failures.load(), last_width.load());
	if (!is_right) {
		exit(1);
	}
}

/// The same parameters with other numbers. The number is the first thing after `skip` bytes, and 0 before.
static Bytes with_numbers(const Bytes &set, size_t skip, const std::vector<uint32_t> &numbers) {
	std::vector<bool> bits;
	const auto put = [&](uint32_t number) {
		int length = 0;
		while ((number + 1) >> (length + 1)) {
			length++;
		}
		bits.insert(bits.end(), length, false);
		for (int bit = length; bit >= 0; bit--) {
			bits.push_back((number + 1) >> bit & 1);
		}
	};
	for (const uint32_t number : numbers) {
		put(number);
	}
	std::vector<bool> old;
	for (size_t at = skip; at < set.size(); at++) {
		for (int bit = 7; bit >= 0; bit--) {
			old.push_back(set[at] >> bit & 1);
		}
	}
	// Each old number is the one bit of a 0.
	bits.insert(bits.end(), old.begin() + numbers.size(), old.end());
	while (bits.size() % 8) {
		bits.push_back(false);
	}
	Bytes result(set.begin(), set.begin() + skip);
	for (size_t at = 0; at < bits.size(); at += 8) {
		uint8_t byte = 0;
		for (size_t bit = 0; bit < 8; bit++) {
			byte = uint8_t(byte << 1 | bits[at + bit]);
		}
		result.push_back(byte);
	}
	while (result.back() == 0) {
		result.pop_back();
	}
	return result;
}

struct Player {
	void *decoder = system_decoder()->open(nullptr);
	int refused = 0;

	Player() {
		pictures = failures = 0;
		is_open = true;
	}

	void play(const Unit &unit) {
		Bytes data;
		for (const Bytes &part : unit) {
			data.insert(data.end(), { 0, 0, 0, 1 });
			data.insert(data.end(), part.begin(), part.end());
		}
		refused += !system_decoder()->decode(decoder, data.data(), data.size(), 0);
	}

	void play(const std::vector<Unit> &stream, size_t from = 0) {
		for (size_t at = from; at < stream.size(); at++) {
			play(stream[at]);
		}
	}

	/// Until this many came out, or for three seconds.
	bool gives(int count) {
		for (int wait = 0; wait < 300 && pictures + failures < count; wait++) {
			std::this_thread::sleep_for(std::chrono::milliseconds(10));
		}
		return pictures == count && failures == 0 && refused == 0;
	}

	/// The same, but there may be more.
	bool gives_most(int count) {
		return gives(count) || (pictures > count && failures == 0 && refused == 0);
	}

	~Player() {
		system_decoder()->close(decoder);
		is_open = false;
	}
};

[[maybe_unused]] static void run_cases(const Streams &streams) {
	const auto &[stream, other, large, huge] = streams;
	const Bytes sequence = stream[0][0], picture = stream[0][1];
	const Bytes second = with_numbers(picture, 1, { 1 });
	{
		Player player;
		player.play(stream);
		check(player.gives(20), "a stream");
		player.play(other);
		check(player.gives(40) && last_width == 320, "another size in the middle");
	}
	for (const bool is_first : { false, true }) {
		Player player;
		std::vector<Unit> both = stream;
		both[0].insert(both[0].begin() + (is_first ? 1 : 2), second);
		player.play(both);
		check(player.gives(20), "two picture parameters, and the slices use the first number");
	}
	{
		Player player;
		std::vector<Unit> later = stream;
		later[10].insert(later[10].begin(), second);
		player.play(later);
		check(player.gives(20), "more picture parameters in the middle");
	}
	{
		// The second stream has the numbers 3 for the sequence and 200 for the picture. Its slices stay, so they use the
		// parameters of the first one, which must not end up with those of the second.
		Player player;
		std::vector<Unit> mixed = stream;
		mixed[0].insert(mixed[0].begin(), { with_numbers(other[0][0], 4, { 3 }), with_numbers(other[0][1], 1, { 200, 3 }) });
		player.play(mixed);
		check(player.gives(20) && last_width == 640, "parameters of another sequence");
	}
	{
		Player player;
		Unit missing = stream[0];
		missing.erase(missing.begin() + 1);
		player.play(missing);
		check(player.refused == 1, "no picture parameters");
		missing[0] = Bytes(5000, 0x67);
		player.play(missing);
		check(player.refused == 2, "parameters that are too long");
		player.play(stream);
		player.refused = 0;
		check(player.gives(20), "a stream after that");
	}
	{
		// High profile, and a scaling list whose first number is 64 zeros: the largest one that there is, 2^31. The decoder of
		// macOS does not read the size itself, so this also asks the reader. After the list there are only ones.
		const Bytes set = { 0x67, 100, 0, 31, 0xad, 0x80, 0, 0, 0, 0, 0, 0, 0, 0x7f };
		h264::Sequence size;
		const bool is_read = h264::read_sequence(set, size);
		Player player;
		Unit unit = stream[0];
		unit[0] = set;
		player.play(unit);
		check(is_read && size.width == 16 && size.height == 16, "the largest number in a scaling list");
	}
	{
		Player player;
		player.play(large);
		check(large.empty() || player.gives(2), "the largest size");
		player.play(huge);
		check(player.refused == int(huge.size()) && pictures == int(large.size()), "a size that nobody needs");
	}
	{
		srand(3);
		Player player;
		for (int round = 0; round < 400; round++) {
			Unit unit = stream[round % 20];
			for (int count = rand() % 6; count >= 0; count--) {
				Bytes &part = unit[rand() % unit.size()];
				part[rand() % part.size()] = uint8_t(rand());
			}
			if (rand() % 4 == 0) {
				unit.back().resize(rand() % unit.back().size());
			}
			player.play(unit);
		}
		check(true, "damaged units");
	}
	for (int round = 0; round < 20; round++) {
		Player player;
		player.play(std::vector<Unit>(stream.begin(), stream.begin() + 5 + round % 7));
	}
	std::this_thread::sleep_for(std::chrono::milliseconds(200));
	check(late == 0, "closed in the middle");
}
