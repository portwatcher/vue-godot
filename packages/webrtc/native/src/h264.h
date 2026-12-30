// What a decoder needs to know of a stream of H.264. The systems decode, and this only looks at the parameters.
#pragma once

#include <cstddef>
#include <cstdint>
#include <map>
#include <vector>

namespace h264 {

using Bytes = std::vector<uint8_t>;

/// A NAL unit without its start code, in the memory of the caller.
struct Part {
	const uint8_t *data;
	size_t size;
};

/// Adds a NAL unit with a start code.
void append(Bytes &data, const uint8_t *from, size_t size);

/// The pictures of a sequence.
struct Sequence {
	uint32_t width = 0;
	uint32_t height = 0;
	/// How to get the colors from the brightness: `matrix_coefficients`, or 2 when the stream does not say.
	uint32_t matrix = 2;
	/// Whether black is 0, and not 16.
	bool is_full_range = false;
};

/// False for parameters that no decoder can use.
bool read_sequence(const Bytes &data, Sequence &sequence);

/// The parameters of a stream, as they come.
class Parameters {
	/// The parameters of a picture belong to those of a sequence.
	struct PictureSet {
		uint32_t sequence;
		Bytes data;
	};
	/// By their numbers. A new one takes the place of the old one with the same number.
	std::map<uint32_t, Bytes> sequences;
	std::map<uint32_t, PictureSet> pictures;

public:
	struct Unit {
		/// Everything but the parameters and the delimiters.
		std::vector<Part> parts;
		bool has_picture = false;
		/// The number of the parameters that its first slice uses.
		uint32_t picture = 0;
	};

	/// Takes an access unit with start codes, and keeps the parameters in it. False for parameters that are not possible.
	bool read(const uint8_t *data, size_t length, Unit &unit);
	/// The parameters for a slice with this number: the ones of its sequence, then all the ones of pictures for it.
	/// Nothing when some are missing.
	std::vector<Bytes> get(uint32_t picture) const;
};

} // namespace h264
