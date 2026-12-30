// The part of MediaCodec that src/android/video_decoder.cpp uses, so that its code runs on a Mac without a device. The
// "decoder" gives a grey picture for each unit. What it does with a real stream is for android_decoder.cpp, on a device.
#pragma once

#include <pthread.h>
#include <sys/types.h>

#include <atomic>
#include <chrono>
#include <condition_variable>
#include <cstdint>
#include <cstring>
#include <deque>
#include <functional>
#include <map>
#include <mutex>
#include <string>
#include <vector>

namespace fake {

/// What happens when the app wants a decoder.
enum class Answer { WORKS,
	IS_MISSING,
	REFUSES,
	/// These two open, and then give no picture: one says nothing, the other has an error.
	IS_SILENT,
	BREAKS };

/// Asked for each decoder, with its name, or "system" for the first one of the system.
inline std::function<Answer(const std::string &name, bool is_quick)> answer = [](const std::string &, bool) { return Answer::WORKS; };
/// For `attempts`, and for what `answer` needs.
inline std::mutex lock;
/// The decoders that the app has set up or tried to, and the parameters that it gave them.
struct Attempt {
	std::string name;
	bool is_quick;
	std::vector<uint8_t> sequence, pictures;
};
inline std::vector<Attempt> attempts;
/// What the app has made and not deleted.
inline std::atomic<int> living = 0;

struct Counted {
	Counted() { living++; }
	~Counted() { living--; }
};

} // namespace fake

enum media_status_t { AMEDIA_OK = 0,
	AMEDIA_ERROR_UNKNOWN = -10000,
	AMEDIA_ERROR_UNSUPPORTED = -10002,
	AMEDIA_IMGREADER_NO_BUFFER_AVAILABLE = -30001 };
enum { AIMAGE_FORMAT_YUV_420_888 = 0x23 };
enum { AMEDIACODEC_BUFFER_FLAG_END_OF_STREAM = 4,
	AMEDIACODEC_INFO_TRY_AGAIN_LATER = -1,
	AMEDIACODEC_INFO_OUTPUT_FORMAT_CHANGED = -2,
	AMEDIACODEC_INFO_OUTPUT_BUFFERS_CHANGED = -3 };
#define AMEDIAFORMAT_KEY_MIME "mime"
#define AMEDIAFORMAT_KEY_WIDTH "width"
#define AMEDIAFORMAT_KEY_HEIGHT "height"
#define AMEDIAFORMAT_KEY_MAX_INPUT_SIZE "max-input-size"

struct AImageCropRect {
	int32_t left, top, right, bottom;
};
struct AMediaCodecBufferInfo {
	int32_t offset, size;
	int64_t presentationTimeUs;
	uint32_t flags;
};

struct AImage : fake::Counted {
	int32_t width, height;
	int64_t time;
	std::vector<uint8_t> data;
};
struct AImageReader : fake::Counted {
	int32_t width, height;
	std::mutex lock;
	std::deque<AImage *> images;
};
using ANativeWindow = AImageReader;
struct AMediaCrypto;
struct AMediaFormat : fake::Counted {
	std::map<std::string, int32_t> numbers;
	std::map<std::string, std::vector<uint8_t>> buffers;
};
struct AMediaCodec : fake::Counted {
	std::string name;
	fake::Answer answer = fake::Answer::WORKS;
	AImageReader *reader = nullptr;
	std::mutex lock;
	std::condition_variable changed;
	std::vector<uint8_t> input;
	std::deque<AMediaCodecBufferInfo> outputs;
};

/// macOS names only the thread that asks.
#ifdef __APPLE__
inline void pthread_setname_np(pthread_t, const char *) {}
#endif

inline media_status_t AImageReader_new(int32_t width, int32_t height, int32_t, int32_t, AImageReader **reader) {
	*reader = new AImageReader;
	(*reader)->width = width;
	(*reader)->height = height;
	return AMEDIA_OK;
}
inline media_status_t AImageReader_getWindow(AImageReader *reader, ANativeWindow **window) {
	*window = reader;
	return AMEDIA_OK;
}
inline void AImage_delete(AImage *image) {
	delete image;
}
inline void AImageReader_delete(AImageReader *reader) {
	for (AImage *image : reader->images) {
		AImage_delete(image);
	}
	delete reader;
}
inline media_status_t AImageReader_acquireNextImage(AImageReader *reader, AImage **image) {
	std::lock_guard<std::mutex> hold(reader->lock);
	if (reader->images.empty()) {
		return AMEDIA_IMGREADER_NO_BUFFER_AVAILABLE;
	}
	*image = reader->images.front();
	reader->images.pop_front();
	return AMEDIA_OK;
}
inline media_status_t AImage_getTimestamp(const AImage *image, int64_t *time) {
	*time = image->time;
	return AMEDIA_OK;
}
inline media_status_t AImage_getCropRect(const AImage *image, AImageCropRect *rect) {
	*rect = { 0, 0, image->width, image->height };
	return AMEDIA_OK;
}
/// The brightness, then U and V by turns.
inline media_status_t AImage_getPlaneData(const AImage *image, int plane, uint8_t **data, int *size) {
	const size_t from = plane ? size_t(image->width) * image->height + plane - 1 : 0;
	*data = const_cast<uint8_t *>(image->data.data()) + from;
	*size = plane ? int(image->data.size() - from) : image->width * image->height;
	return AMEDIA_OK;
}
inline media_status_t AImage_getPlaneRowStride(const AImage *image, int, int32_t *stride) {
	*stride = image->width;
	return AMEDIA_OK;
}
inline media_status_t AImage_getPlanePixelStride(const AImage *, int plane, int32_t *stride) {
	*stride = plane ? 2 : 1;
	return AMEDIA_OK;
}

inline AMediaFormat *AMediaFormat_new() {
	return new AMediaFormat;
}
inline void AMediaFormat_delete(AMediaFormat *format) {
	delete format;
}
inline void AMediaFormat_setString(AMediaFormat *, const char *, const char *) {}
inline void AMediaFormat_setInt32(AMediaFormat *format, const char *name, int32_t value) {
	format->numbers[name] = value;
}
inline void AMediaFormat_setBuffer(AMediaFormat *format, const char *name, const void *data, size_t size) {
	const uint8_t *bytes = static_cast<const uint8_t *>(data);
	format->buffers[name].assign(bytes, bytes + size);
}

inline AMediaCodec *AMediaCodec_createCodecByName(const char *name) {
	std::lock_guard<std::mutex> hold(fake::lock);
	if (fake::answer(name, false) == fake::Answer::IS_MISSING) {
		return nullptr;
	}
	AMediaCodec *codec = new AMediaCodec;
	codec->name = name;
	return codec;
}
inline AMediaCodec *AMediaCodec_createDecoderByType(const char *) {
	return AMediaCodec_createCodecByName("system");
}
inline media_status_t AMediaCodec_configure(AMediaCodec *codec, const AMediaFormat *format, ANativeWindow *window, AMediaCrypto *, uint32_t) {
	std::lock_guard<std::mutex> hold(fake::lock);
	const bool is_quick = format->numbers.count("low-latency") > 0;
	fake::attempts.push_back({ codec->name, is_quick, format->buffers.at("csd-0"), format->buffers.at("csd-1") });
	codec->reader = window;
	codec->input.resize(size_t(format->numbers.at(AMEDIAFORMAT_KEY_MAX_INPUT_SIZE)));
	codec->answer = fake::answer(codec->name, is_quick);
	return codec->answer == fake::Answer::REFUSES ? AMEDIA_ERROR_UNSUPPORTED : AMEDIA_OK;
}
inline media_status_t AMediaCodec_start(AMediaCodec *) {
	return AMEDIA_OK;
}
inline media_status_t AMediaCodec_stop(AMediaCodec *) {
	return AMEDIA_OK;
}
inline media_status_t AMediaCodec_delete(AMediaCodec *codec) {
	delete codec;
	return AMEDIA_OK;
}
/// It works on four units at a time. The silent one takes all of them.
inline ssize_t AMediaCodec_dequeueInputBuffer(AMediaCodec *codec, int64_t microseconds) {
	std::unique_lock<std::mutex> hold(codec->lock);
	const bool is_free = codec->changed.wait_for(hold, std::chrono::microseconds(microseconds), [codec] { return codec->outputs.size() < 4 || codec->answer == fake::Answer::IS_SILENT; });
	return is_free ? 0 : AMEDIACODEC_INFO_TRY_AGAIN_LATER;
}
inline uint8_t *AMediaCodec_getInputBuffer(AMediaCodec *codec, size_t, size_t *size) {
	*size = codec->input.size();
	return codec->input.data();
}
inline media_status_t AMediaCodec_queueInputBuffer(AMediaCodec *codec, size_t, off_t, size_t size, uint64_t time, uint32_t flags) {
	{
		std::lock_guard<std::mutex> hold(codec->lock);
		codec->outputs.push_back({ 0, int32_t(size), int64_t(time), flags });
	}
	codec->changed.notify_all();
	return AMEDIA_OK;
}
inline ssize_t AMediaCodec_dequeueOutputBuffer(AMediaCodec *codec, AMediaCodecBufferInfo *info, int64_t microseconds) {
	std::unique_lock<std::mutex> hold(codec->lock);
	if (!codec->changed.wait_for(hold, std::chrono::microseconds(microseconds), [codec] { return !codec->outputs.empty() && codec->answer != fake::Answer::IS_SILENT; })) {
		return AMEDIACODEC_INFO_TRY_AGAIN_LATER;
	}
	if (codec->answer == fake::Answer::BREAKS) {
		return AMEDIA_ERROR_UNKNOWN;
	}
	*info = codec->outputs.front();
	return 0;
}
inline media_status_t AMediaCodec_releaseOutputBuffer(AMediaCodec *codec, size_t, bool is_drawn) {
	int64_t time;
	{
		std::lock_guard<std::mutex> hold(codec->lock);
		time = codec->outputs.front().presentationTimeUs;
		codec->outputs.pop_front();
	}
	codec->changed.notify_all();
	if (is_drawn) {
		AImage *image = new AImage;
		image->width = codec->reader->width;
		image->height = codec->reader->height;
		image->time = time * 1000;
		image->data.assign(size_t(image->width) * image->height * 3 / 2, 128);
		std::lock_guard<std::mutex> hold(codec->reader->lock);
		codec->reader->images.push_back(image);
	}
	return AMEDIA_OK;
}
