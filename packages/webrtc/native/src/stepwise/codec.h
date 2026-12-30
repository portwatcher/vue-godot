// A decoder that takes one unit and gives its picture at once. The folder of the system has `open_codec`.
#pragma once

#include "../h264.h"
#include "../yuv.h"

#include <functional>
#include <memory>

/// A picture in the memory of the codec. It is valid until the end of the call that gets it.
struct CodecPicture {
	yuv::Plane light, u, v;
	uint32_t width, height;
	int64_t ticks;
};

class Codec {
public:
	using Take = std::function<void(const CodecPicture &)>;

	virtual ~Codec() = default;
	/// One access unit with start codes. False when the codec cannot go on.
	virtual bool decode(const h264::Bytes &unit, int64_t ticks, const Take &take) = 0;
	/// The pictures that are still in it.
	virtual void finish(const Take &) {}
};

/// Whether this computer has a decoder at all.
bool has_codec();
/// For pictures of this size. Null when the system cannot open one. Each codec stays in the thread that opened it.
std::unique_ptr<Codec> open_codec(const h264::Sequence &sequence);
