// From the colors of a video to the ones of Godot, for the systems whose decoder does not do that.
#pragma once

#include "h264.h"

#include <algorithm>
#include <cstdint>

namespace yuv {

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

inline uint8_t to_byte(int32_t value) {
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

inline void convert(const Plane &light, const Plane &u, const Plane &v, uint8_t *out, uint32_t width, uint32_t height, const h264::Sequence &sequence) {
	// What the stream does not say is as in Chrome: the older ones.
	const bool is_new = sequence.matrix == 1;
	const Colors &colors = sequence.is_full_range ? (is_new ? BT709_FULL : BT601_FULL) : (is_new ? BT709 : BT601);
	const auto row = u.step == 2 ? convert_row<2> : convert_row<1>;
	for (uint32_t y = 0; y < height; y++) {
		row(light.data + size_t(y) * light.row, u.data + size_t(y / 2) * u.row, v.data + size_t(y / 2) * v.row, out + size_t(y) * width * 4, width, colors, sequence.is_full_range ? 0 : 16);
	}
}

} // namespace yuv
