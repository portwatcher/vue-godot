// The decoder of FFmpeg. Linux has none of its own, and nearly every desktop has this library. It is opened at run time, in
// each version since FFmpeg 4: without it a call has sound and no picture. Only what is the same in all of these versions
// is used, so the headers of one version are not needed.
#include "../stepwise/codec.h"

#include <dlfcn.h>

#include <cstring>
#include <string>

namespace {

// The first members of the types of FFmpeg. More follow in each version, and only FFmpeg makes these objects.
struct AVPacket {
	void *buffer;
	int64_t pts, dts;
	uint8_t *data;
	int size;
};
struct AVFrame {
	uint8_t *data[8];
	int linesize[8];
	uint8_t **extended_data;
	int width, height, nb_samples, format;
};
struct AVCodec;
struct AVCodecContext;
struct AVDictionary;

constexpr int CODEC_H264 = 27;
constexpr int YUV420P = 0, YUVJ420P = 12;
/// libavcodec with the libavutil of the same version.
constexpr int VERSIONS[][2] = { { 62, 60 }, { 61, 59 }, { 60, 58 }, { 59, 57 }, { 58, 56 } };

struct Ffmpeg {
	const AVCodec *(*avcodec_find_decoder)(int) = nullptr;
	AVCodecContext *(*avcodec_alloc_context3)(const AVCodec *) = nullptr;
	int (*avcodec_open2)(AVCodecContext *, const AVCodec *, AVDictionary **) = nullptr;
	void (*avcodec_free_context)(AVCodecContext **) = nullptr;
	int (*avcodec_send_packet)(AVCodecContext *, const AVPacket *) = nullptr;
	int (*avcodec_receive_frame)(AVCodecContext *, AVFrame *) = nullptr;
	AVPacket *(*av_packet_alloc)() = nullptr;
	int (*av_new_packet)(AVPacket *, int) = nullptr;
	void (*av_packet_free)(AVPacket **) = nullptr;
	AVFrame *(*av_frame_alloc)() = nullptr;
	void (*av_frame_free)(AVFrame **) = nullptr;
	int (*av_dict_set)(AVDictionary **, const char *, const char *, int) = nullptr;
	void (*av_dict_free)(AVDictionary **) = nullptr;
	void (*av_log_set_level)(int) = nullptr;
	const AVCodec *codec = nullptr;

	Ffmpeg() {
		for (const auto &[codec_version, util_version] : VERSIONS) {
			if (load(codec_version, util_version)) {
				codec = avcodec_find_decoder(CODEC_H264);
				// It writes a line for each damaged picture.
				av_log_set_level(-8);
				return;
			}
		}
	}

	bool load(int codec_version, int util_version) {
		// The versions of one library do not mix, so nothing of it may be seen by others.
		void *util = dlopen(("libavutil.so." + std::to_string(util_version)).c_str(), RTLD_NOW | RTLD_LOCAL);
		void *library = util ? dlopen(("libavcodec.so." + std::to_string(codec_version)).c_str(), RTLD_NOW | RTLD_LOCAL) : nullptr;
		const auto find = [](void *from, auto &function, const char *name) {
			function = reinterpret_cast<std::remove_reference_t<decltype(function)>>(dlsym(from, name));
			return function != nullptr;
		};
		const bool done = library && find(library, avcodec_find_decoder, "avcodec_find_decoder") && find(library, avcodec_alloc_context3, "avcodec_alloc_context3") &&
				find(library, avcodec_open2, "avcodec_open2") && find(library, avcodec_free_context, "avcodec_free_context") &&
				find(library, avcodec_send_packet, "avcodec_send_packet") && find(library, avcodec_receive_frame, "avcodec_receive_frame") &&
				find(library, av_packet_alloc, "av_packet_alloc") && find(library, av_new_packet, "av_new_packet") && find(library, av_packet_free, "av_packet_free") &&
				find(util, av_frame_alloc, "av_frame_alloc") && find(util, av_frame_free, "av_frame_free") && find(util, av_dict_set, "av_dict_set") &&
				find(util, av_dict_free, "av_dict_free") && find(util, av_log_set_level, "av_log_set_level");
		if (!done) {
			for (void *opened : { library, util }) {
				if (opened) {
					dlclose(opened);
				}
			}
		}
		return done;
	}
};

const Ffmpeg &ffmpeg() {
	static const Ffmpeg loaded;
	return loaded;
}

class FfmpegCodec : public Codec {
	const Ffmpeg &f = ffmpeg();
	AVCodecContext *context = nullptr;
	AVFrame *frame = nullptr;

public:
	bool open() {
		context = f.avcodec_alloc_context3(f.codec);
		frame = f.av_frame_alloc();
		if (!context || !frame) {
			return false;
		}
		// With these a picture comes out before the next unit goes in. Several threads would each keep one.
		AVDictionary *options = nullptr;
		f.av_dict_set(&options, "threads", "1", 0);
		f.av_dict_set(&options, "flags", "low_delay", 0);
		const bool done = f.avcodec_open2(context, f.codec, &options) == 0;
		f.av_dict_free(&options);
		return done;
	}

	~FfmpegCodec() override {
		f.av_frame_free(&frame);
		f.avcodec_free_context(&context);
	}

	bool decode(const h264::Bytes &unit, int64_t ticks, const Take &take) override {
		AVPacket *next = f.av_packet_alloc();
		if (!next || f.av_new_packet(next, int(unit.size())) != 0) {
			f.av_packet_free(&next);
			return false;
		}
		std::memcpy(next->data, unit.data(), unit.size());
		const int sent = f.avcodec_send_packet(context, next);
		f.av_packet_free(&next);
		if (sent != 0) {
			return false;
		}
		// Calls send no pictures out of order, so the picture is the one of this unit.
		while (f.avcodec_receive_frame(context, frame) == 0) {
			if (frame->format != YUV420P && frame->format != YUVJ420P) {
				return false;
			}
			take({ { frame->data[0], frame->linesize[0], 1 }, { frame->data[1], frame->linesize[1], 1 }, { frame->data[2], frame->linesize[2], 1 }, uint32_t(frame->width), uint32_t(frame->height), ticks });
		}
		return true;
	}
};

} // namespace

bool has_codec() {
	return ffmpeg().codec != nullptr;
}

std::unique_ptr<Codec> open_codec(const h264::Sequence &) {
	auto codec = std::make_unique<FfmpegCodec>();
	return codec->open() ? std::move(codec) : nullptr;
}
