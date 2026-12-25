// The decoder of macOS with streams from the encoder of macOS. `npm run test:decoder` builds and runs this without Godot.
#include "../src/video_decoder.h"

#import <Foundation/Foundation.h>
#import <VideoToolbox/VideoToolbox.h>

#include <atomic>
#include <cstdio>
#include <cstdlib>
#include <thread>
#include <vector>

using Bytes = std::vector<uint8_t>;

static std::atomic<int> pictures = 0;
static std::atomic<int> failures = 0;
static std::atomic<uint32_t> last_width = 0;
static std::atomic<bool> is_open = false;
static std::atomic<int> late = 0;

void vgw_decoded(const VgwOutput *, void *image, int64_t, uint32_t width, uint32_t) {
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

/// The NAL units of each picture, without start codes. A key frame begins with its sequence and picture parameters.
using Unit = std::vector<Bytes>;

static void encoded(void *stream, void *, OSStatus status, VTEncodeInfoFlags, CMSampleBufferRef sample) {
	if (status != noErr || !sample) {
		return;
	}
	Unit unit;
	CFArrayRef attachments = CMSampleBufferGetSampleAttachmentsArray(sample, false);
	const bool is_key = !attachments || !CFDictionaryContainsKey((CFDictionaryRef)CFArrayGetValueAtIndex(attachments, 0), kCMSampleAttachmentKey_NotSync);
	for (size_t index = 0; is_key && index < 2; index++) {
		const uint8_t *set;
		size_t size;
		CMVideoFormatDescriptionGetH264ParameterSetAtIndex(CMSampleBufferGetFormatDescription(sample), index, &set, &size, nullptr, nullptr);
		unit.emplace_back(set, set + size);
	}
	CMBlockBufferRef block = CMSampleBufferGetDataBuffer(sample);
	Bytes data(CMBlockBufferGetDataLength(block));
	CMBlockBufferCopyDataBytes(block, 0, data.size(), data.data());
	for (size_t at = 0; at + 4 <= data.size();) {
		const size_t size = size_t(data[at]) << 24 | data[at + 1] << 16 | data[at + 2] << 8 | data[at + 3];
		unit.emplace_back(data.begin() + at + 4, data.begin() + at + 4 + size);
		at += 4 + size;
	}
	static_cast<std::vector<Unit> *>(stream)->push_back(unit);
}

static std::vector<Unit> encode(int width, int height, int count) {
	std::vector<Unit> stream;
	VTCompressionSessionRef session = nullptr;
	if (VTCompressionSessionCreate(nullptr, width, height, kCMVideoCodecType_H264, nullptr, nullptr, nullptr, encoded, &stream, &session) != noErr) {
		return stream;
	}
	VTSessionSetProperty(session, kVTCompressionPropertyKey_AllowFrameReordering, kCFBooleanFalse);
	for (int index = 0; index < count; index++) {
		CVPixelBufferRef image = nullptr;
		CVPixelBufferCreate(nullptr, width, height, kCVPixelFormatType_32BGRA, nullptr, &image);
		CVPixelBufferLockBaseAddress(image, 0);
		uint8_t *data = static_cast<uint8_t *>(CVPixelBufferGetBaseAddress(image));
		const size_t row = CVPixelBufferGetBytesPerRow(image);
		for (size_t at = 0; at < row * height; at++) {
			data[at] = uint8_t(at % row / 4 + at / row + index * 7);
		}
		CVPixelBufferUnlockBaseAddress(image, 0);
		VTCompressionSessionEncodeFrame(session, image, CMTimeMake(index * 3000, 90000), kCMTimeInvalid, nullptr, nullptr, nullptr);
		CVPixelBufferRelease(image);
	}
	VTCompressionSessionCompleteFrames(session, kCMTimeInvalid);
	VTCompressionSessionInvalidate(session);
	CFRelease(session);
	return stream;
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

	~Player() {
		system_decoder()->close(decoder);
		is_open = false;
	}
};

int main() {
	const std::vector<Unit> stream = encode(640, 360, 20);
	const std::vector<Unit> other = encode(320, 180, 20);
	if (stream.size() != 20 || other.size() != 20 || stream[0].size() < 3) {
		printf("skipped: this computer has no H.264 encoder\n");
		return 0;
	}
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
		const std::vector<Unit> large = encode(4096, 2304, 2), huge = encode(8192, 4320, 1);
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
