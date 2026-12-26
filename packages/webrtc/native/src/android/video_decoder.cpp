// H.264 with MediaCodec. Each picture comes in the colors of the camera from a few buffers of the system, so a thread here
// makes RGBA of it at once, in memory that Godot takes as it is.
#include "../h264.h"
#include "../video_decoder.h"
#include "../ways.h"

#include <media/NdkImageReader.h>
#include <media/NdkMediaCodec.h>
#include <media/NdkMediaFormat.h>
#include <pthread.h>

#include <algorithm>
#include <atomic>
#include <chrono>
#include <condition_variable>
#include <cstring>
#include <deque>
#include <mutex>
#include <thread>

namespace {

using h264::Bytes;
using h264::Part;
using Clock = std::chrono::steady_clock;

constexpr const char *MIME = "video/avc";
struct Way {
	/// Null for the first one of the system.
	const char *codec;
	/// Whether it has to give a picture as soon as it has it.
	bool is_quick;
};
/// The first one of the system has hardware when there is some. Then the ones of Android itself: another app can have all of
/// the hardware.
constexpr Way WAYS[] = {
	{ nullptr, true },
	{ nullptr, false },
	{ "c2.android.avc.decoder", true },
	{ "c2.android.avc.decoder", false },
	{ "OMX.google.h264.decoder", true },
	{ "OMX.google.h264.decoder", false },
};
constexpr size_t WAY_COUNT = sizeof(WAYS) / sizeof(WAYS[0]);
/// For all streams of the app.
Ways ways(WAY_COUNT);
constexpr int32_t BUFFERS = 3;
/// How long a thread waits for the decoder before it looks whether it has to end, in microseconds.
constexpr int64_t LOOK = 10'000;
/// A decoder that takes nothing for that long, or keeps so many units, does not work.
constexpr std::chrono::milliseconds PATIENCE{ 500 };
constexpr size_t MAX_KEPT = 30;
/// For the smallest pictures.
constexpr int32_t MIN_INPUT = 1 << 16;

/// Colors as 16.16 numbers: what red gets of V, green of U and V, and blue of U.
struct Colors {
	int32_t light, red_v, green_u, green_v, blue_u;
};
constexpr int32_t fixed(double value) {
	return int32_t(value * 65536 + (value < 0 ? -0.5 : 0.5));
}
constexpr Colors BT601 = { fixed(1.164384), fixed(1.596027), fixed(-0.391762), fixed(-0.812968), fixed(2.017232) };
constexpr Colors BT601_FULL = { fixed(1), fixed(1.402), fixed(-0.344136), fixed(-0.714136), fixed(1.772) };
constexpr Colors BT709 = { fixed(1.164384), fixed(1.792741), fixed(-0.213249), fixed(-0.532909), fixed(2.112402) };
constexpr Colors BT709_FULL = { fixed(1), fixed(1.5748), fixed(-0.187324), fixed(-0.468124), fixed(1.8556) };

struct Plane {
	const uint8_t *data = nullptr;
	int32_t row = 0;
	/// Between two values: 2 when U and V are in one plane.
	int32_t step = 1;
};

uint8_t to_byte(int32_t value) {
	return uint8_t(std::clamp(value >> 16, 0, 255));
}

/// The compiler makes vector code of it for each STEP.
template <int STEP>
void convert_row(const uint8_t *light, const uint8_t *u, const uint8_t *v, uint8_t *__restrict out, uint32_t width, const Colors &colors, int32_t black) {
	for (uint32_t x = 0; x < width; x++) {
		const int32_t l = (light[x] - black) * colors.light + (1 << 15);
		const int32_t cu = u[x / 2 * STEP] - 128, cv = v[x / 2 * STEP] - 128;
		out[x * 4] = to_byte(l + cv * colors.red_v);
		out[x * 4 + 1] = to_byte(l + cu * colors.green_u + cv * colors.green_v);
		out[x * 4 + 2] = to_byte(l + cu * colors.blue_u);
		out[x * 4 + 3] = 255;
	}
}

void convert(const Plane &light, const Plane &u, const Plane &v, uint8_t *out, uint32_t width, uint32_t height, const h264::Sequence &sequence) {
	// What the stream does not say is as in Chrome: the older ones.
	const bool is_new = sequence.matrix == 1;
	const Colors &colors = sequence.is_full_range ? (is_new ? BT709_FULL : BT601_FULL) : (is_new ? BT709 : BT601);
	const auto row = u.step == 2 ? convert_row<2> : convert_row<1>;
	for (uint32_t y = 0; y < height; y++) {
		row(light.data + size_t(y) * light.row, u.data + size_t(y / 2) * u.row, v.data + size_t(y / 2) * v.row, out + size_t(y) * width * 4, width, colors, sequence.is_full_range ? 0 : 16);
	}
}

struct Decoder {
	const VgwOutput *output = nullptr;
	h264::Parameters parameters;
	/// What the codec works with: a sequence and all its picture parameters.
	std::vector<Bytes> sets;
	h264::Sequence sequence;
	AMediaCodec *codec = nullptr;
	AImageReader *reader = nullptr;
	/// Takes the pictures out.
	std::thread thread;
	std::atomic<bool> is_ending = false;
	std::atomic<bool> is_broken = false;
	/// Its place in WAYS, and whether `ways` knows how this one went.
	size_t way = 0;
	std::atomic<bool> is_judged = false;
	std::mutex lock;
	std::condition_variable changed;
	/// The units in the codec: their time for it, which only rises, and their RTP time.
	std::deque<std::pair<int64_t, int64_t>> units;
	int64_t last_time = 0;
	bool has_end = false;

	bool open(const std::vector<Bytes> &new_sets);
	bool open_codec(const std::vector<Bytes> &with, const h264::Sequence &size);
	void judge(bool has_picture);
	void close(bool finish);
	bool put(const Bytes &data, int64_t ticks, uint32_t flags);
	void take_pictures();
	bool draw(int64_t time, int64_t ticks);
};

void append(Bytes &data, const uint8_t *from, size_t size) {
	const uint8_t start[] = { 0, 0, 0, 1 };
	data.insert(data.end(), start, start + sizeof(start));
	data.insert(data.end(), from, from + size);
}

bool Decoder::open_codec(const std::vector<Bytes> &with, const h264::Sequence &size) {
	const auto [name, is_quick] = WAYS[way];
	const int32_t width = int32_t(size.width), height = int32_t(size.height);
	ANativeWindow *window = nullptr;
	if (AImageReader_new(width, height, AIMAGE_FORMAT_YUV_420_888, BUFFERS, &reader) != AMEDIA_OK || AImageReader_getWindow(reader, &window) != AMEDIA_OK) {
		return false;
	}
	codec = name ? AMediaCodec_createCodecByName(name) : AMediaCodec_createDecoderByType(MIME);
	if (!codec) {
		return false;
	}
	Bytes first, others;
	append(first, with[0].data(), with[0].size());
	for (size_t index = 1; index < with.size(); index++) {
		append(others, with[index].data(), with[index].size());
	}
	AMediaFormat *format = AMediaFormat_new();
	AMediaFormat_setString(format, AMEDIAFORMAT_KEY_MIME, MIME);
	AMediaFormat_setInt32(format, AMEDIAFORMAT_KEY_WIDTH, width);
	AMediaFormat_setInt32(format, AMEDIAFORMAT_KEY_HEIGHT, height);
	AMediaFormat_setInt32(format, AMEDIAFORMAT_KEY_MAX_INPUT_SIZE, std::max(MIN_INPUT, width * height));
	AMediaFormat_setBuffer(format, "csd-0", first.data(), first.size());
	AMediaFormat_setBuffer(format, "csd-1", others.data(), others.size());
	if (is_quick) {
		// From Android 11. Before that nothing reads it.
		AMediaFormat_setInt32(format, "low-latency", 1);
		AMediaFormat_setInt32(format, "priority", 0);
	}
	const bool done = AMediaCodec_configure(codec, format, window, nullptr, 0) == AMEDIA_OK && AMediaCodec_start(codec) == AMEDIA_OK;
	AMediaFormat_delete(format);
	return done;
}

/// Starts a decoder for these parameters.
bool Decoder::open(const std::vector<Bytes> &new_sets) {
	h264::Sequence size;
	if (!h264::read_sequence(new_sets[0], size) || int64_t(size.width) * size.height > VGW_MAX_PIXELS) {
		return false;
	}
	for (way = ways.next(0); way < WAY_COUNT; way = ways.next(way + 1)) {
		if (open_codec(new_sets, size)) {
			sets = new_sets;
			sequence = size;
			thread = std::thread(&Decoder::take_pictures, this);
			return true;
		}
		close(false);
	}
	ways.start_again();
	return false;
}

/// Its first picture counts, or its end without one. That is known here first: the core lets go of a decoder that fails.
void Decoder::judge(bool has_picture) {
	if (is_judged.exchange(true)) {
		return;
	}
	if (has_picture) {
		ways.gave_picture(way);
	} else {
		ways.gave_none(way);
	}
}

/// `finish` waits for the pictures that are still in the codec.
void Decoder::close(bool finish) {
	if (thread.joinable()) {
		if (finish && !is_broken && put({}, 0, AMEDIACODEC_BUFFER_FLAG_END_OF_STREAM)) {
			std::unique_lock<std::mutex> hold(lock);
			changed.wait_for(hold, PATIENCE, [this] { return has_end || is_broken; });
		}
		{
			std::lock_guard<std::mutex> hold(lock);
			is_ending = true;
		}
		changed.notify_all();
		thread.join();
		AMediaCodec_stop(codec);
	}
	if (codec) {
		AMediaCodec_delete(codec);
		codec = nullptr;
	}
	if (reader) {
		AImageReader_delete(reader);
		reader = nullptr;
	}
	units.clear();
	sets.clear();
	last_time = 0;
	is_ending = is_broken = is_judged = has_end = false;
}

/// Gives the codec a unit.
bool Decoder::put(const Bytes &data, int64_t ticks, uint32_t flags) {
	const Clock::time_point end = Clock::now() + PATIENCE;
	ssize_t index;
	while ((index = AMediaCodec_dequeueInputBuffer(codec, LOOK)) < 0) {
		if (index != AMEDIACODEC_INFO_TRY_AGAIN_LATER || is_broken || Clock::now() > end) {
			return false;
		}
	}
	size_t size = 0;
	uint8_t *buffer = AMediaCodec_getInputBuffer(codec, size_t(index), &size);
	if (!buffer || size < data.size()) {
		return false;
	}
	if (!data.empty()) {
		std::memcpy(buffer, data.data(), data.size());
	}
	int64_t time = 0;
	{
		std::lock_guard<std::mutex> hold(lock);
		if (units.size() >= MAX_KEPT) {
			return false;
		}
		// In microseconds, as the codec can plan with it.
		time = last_time = std::max(last_time + 1, ticks * 100 / 9);
		units.emplace_back(time, ticks);
	}
	changed.notify_all();
	return AMediaCodec_queueInputBuffer(codec, size_t(index), 0, data.size(), uint64_t(time), flags) == AMEDIA_OK;
}

/// Turns the picture that the codec has just drawn into RGBA.
bool Decoder::draw(int64_t time, int64_t ticks) {
	const Clock::time_point end = Clock::now() + PATIENCE;
	AImage *image = nullptr;
	while (true) {
		const media_status_t status = AImageReader_acquireNextImage(reader, &image);
		if (status == AMEDIA_OK) {
			int64_t drawn = 0;
			AImage_getTimestamp(image, &drawn);
			if (drawn >= time * 1000) {
				break;
			}
			AImage_delete(image);
			image = nullptr;
		} else if (status != AMEDIA_IMGREADER_NO_BUFFER_AVAILABLE || is_ending || Clock::now() > end) {
			return false;
		} else {
			std::this_thread::sleep_for(std::chrono::microseconds(500));
		}
	}
	AImageCropRect crop = {};
	Plane planes[3];
	bool done = AImage_getCropRect(image, &crop) == AMEDIA_OK && crop.left >= 0 && crop.top >= 0 && crop.right > crop.left && crop.bottom > crop.top;
	for (int index = 0; done && index < 3; index++) {
		Plane &plane = planes[index];
		uint8_t *data = nullptr;
		int size = 0;
		done = AImage_getPlaneData(image, index, &data, &size) == AMEDIA_OK && AImage_getPlaneRowStride(image, index, &plane.row) == AMEDIA_OK && AImage_getPlanePixelStride(image, index, &plane.step) == AMEDIA_OK;
		const int64_t part = index ? 2 : 1;
		const int64_t last = int64_t((crop.bottom - 1) / part) * plane.row + int64_t((crop.right - 1) / part) * plane.step;
		done = done && data && plane.row > 0 && (plane.step == 1 || (index && plane.step == 2)) && last < size;
		if (done) {
			plane.data = data + int64_t(crop.top / part) * plane.row + int64_t(crop.left / part) * plane.step;
		}
	}
	const uint32_t width = uint32_t(crop.right - crop.left), height = uint32_t(crop.bottom - crop.top);
	uint8_t *out = nullptr;
	Pixels *pixels = done && int64_t(width) * height <= VGW_MAX_PIXELS ? new_pixels(size_t(width) * height * 4, out) : nullptr;
	if (pixels) {
		convert(planes[0], planes[1], planes[2], out, width, height, sequence);
	}
	AImage_delete(image);
	if (!pixels) {
		return false;
	}
	judge(true);
	vgw_decoded(output, pixels, ticks, width, height);
	return true;
}

void Decoder::take_pictures() {
	pthread_setname_np(pthread_self(), "webrtc-pictures");
	while (true) {
		{
			std::unique_lock<std::mutex> hold(lock);
			changed.wait(hold, [this] { return is_ending || !units.empty(); });
			if (is_ending) {
				return;
			}
		}
		AMediaCodecBufferInfo info = {};
		const ssize_t index = AMediaCodec_dequeueOutputBuffer(codec, &info, LOOK);
		if (index == AMEDIACODEC_INFO_TRY_AGAIN_LATER || index == AMEDIACODEC_INFO_OUTPUT_FORMAT_CHANGED || index == AMEDIACODEC_INFO_OUTPUT_BUFFERS_CHANGED) {
			continue;
		}
		const bool is_end = index >= 0 && (info.flags & AMEDIACODEC_BUFFER_FLAG_END_OF_STREAM);
		bool done = index >= 0 && AMediaCodec_releaseOutputBuffer(codec, size_t(index), !is_end) == AMEDIA_OK;
		if (done && !is_end) {
			std::vector<int64_t> missing;
			int64_t ticks = 0;
			bool is_known = false;
			{
				std::lock_guard<std::mutex> hold(lock);
				for (; !units.empty() && units.front().first <= info.presentationTimeUs; units.pop_front()) {
					is_known = units.front().first == info.presentationTimeUs;
					ticks = units.front().second;
					if (!is_known) {
						missing.push_back(ticks);
					}
				}
			}
			for (const int64_t unit : missing) {
				vgw_decoded(output, nullptr, unit, 0, 0);
			}
			done = is_known && draw(info.presentationTimeUs, ticks);
		}
		if (done && !is_end) {
			continue;
		}
		if (!done && !is_ending) {
			judge(false);
			vgw_decoded(output, nullptr, 0, 0, 0);
		}
		{
			std::lock_guard<std::mutex> hold(lock);
			has_end = is_end;
			is_broken = !is_end;
		}
		changed.notify_all();
		return;
	}
}

void *open_decoder(const VgwOutput *output) {
	Decoder *decoder = new Decoder;
	decoder->output = output;
	return decoder;
}

bool decode(void *handle, const uint8_t *data, size_t length, int64_t ticks) {
	Decoder &decoder = *static_cast<Decoder *>(handle);
	h264::Parameters::Unit unit;
	if (!decoder.parameters.read(data, length, unit)) {
		return false;
	}
	if (!unit.has_picture) {
		return true;
	}
	if (decoder.is_broken) {
		decoder.close(false);
		return false;
	}
	const std::vector<Bytes> sets = decoder.parameters.get(unit.picture);
	if (sets.empty()) {
		return false;
	}
	Bytes bytes;
	bytes.reserve(length + 64);
	// Not every codec takes another size, so each sequence gets its own one.
	if (!decoder.codec || sets[0] != decoder.sets[0]) {
		decoder.close(true);
		if (!decoder.open(sets)) {
			return false;
		}
	} else if (sets != decoder.sets) {
		for (size_t index = 1; index < sets.size(); index++) {
			append(bytes, sets[index].data(), sets[index].size());
		}
		decoder.sets = sets;
	}
	for (const Part &part : unit.parts) {
		append(bytes, part.data, part.size);
	}
	if (decoder.put(bytes, ticks, 0)) {
		return true;
	}
	decoder.judge(false);
	decoder.close(false);
	return false;
}

void close_decoder(void *handle) {
	Decoder *decoder = static_cast<Decoder *>(handle);
	decoder->close(false);
	delete decoder;
}

void release_image(void *image) {
	free_pixels(static_cast<Pixels *>(image));
}

} // namespace

const VgwDecoder *system_decoder() {
	static const VgwDecoder decoder = { open_decoder, decode, close_decoder, release_image };
	return &decoder;
}

Pixels *ready_pixels(void *image) {
	return static_cast<Pixels *>(image);
}
