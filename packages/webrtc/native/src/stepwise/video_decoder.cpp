// H.264 with a codec that works stepwise, in the thread of the screen. It makes RGBA of each picture at once, in memory that
// Godot takes as it is.
#include "../video_decoder.h"
#include "codec.h"

namespace {

using h264::Bytes;

struct Decoder {
	const VgwOutput *output = nullptr;
	h264::Parameters parameters;
	/// What the codec works with: a sequence and all its picture parameters.
	std::vector<Bytes> sets;
	h264::Sequence sequence;
	std::unique_ptr<Codec> codec;

	void draw(const CodecPicture &picture) const {
		uint8_t *out = nullptr;
		Pixels *pixels = nullptr;
		if (picture.width > 0 && picture.height > 0 && int64_t(picture.width) * picture.height <= VGW_MAX_PIXELS) {
			pixels = new_pixels(size_t(picture.width) * picture.height * 4, out);
			yuv::convert(picture.light, picture.u, picture.v, out, picture.width, picture.height, sequence);
		}
		vgw_decoded(output, pixels, picture.ticks, picture.width, picture.height);
	}

	Codec::Take take() const {
		return [this](const CodecPicture &picture) { draw(picture); };
	}

	void close(bool finish) {
		if (codec && finish) {
			codec->finish(take());
		}
		codec.reset();
		sets.clear();
	}
};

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
	const std::vector<Bytes> sets = decoder.parameters.get(unit.picture);
	if (sets.empty()) {
		return false;
	}
	// Not every codec takes another size, so each sequence gets its own one.
	if (!decoder.codec || sets[0] != decoder.sets[0]) {
		decoder.close(true);
		h264::Sequence size;
		if (!h264::read_sequence(sets[0], size) || int64_t(size.width) * size.height > VGW_MAX_PIXELS) {
			return false;
		}
		decoder.sequence = size;
		decoder.codec = open_codec(size);
		if (!decoder.codec) {
			return false;
		}
	}
	Bytes bytes;
	bytes.reserve(length + 64);
	if (sets != decoder.sets) {
		for (const Bytes &set : sets) {
			h264::append(bytes, set.data(), set.size());
		}
		decoder.sets = sets;
	}
	for (const h264::Part &part : unit.parts) {
		h264::append(bytes, part.data, part.size);
	}
	if (decoder.codec->decode(bytes, ticks, decoder.take())) {
		return true;
	}
	decoder.close(false);
	return false;
}

void close_decoder(void *handle) {
	delete static_cast<Decoder *>(handle);
}

void release_image(void *image) {
	free_pixels(static_cast<Pixels *>(image));
}

} // namespace

const VgwDecoder *system_decoder() {
	static const VgwDecoder decoder = { open_decoder, decode, close_decoder, release_image };
	return has_codec() ? &decoder : nullptr;
}

Pixels *ready_pixels(void *image) {
	return static_cast<Pixels *>(image);
}
