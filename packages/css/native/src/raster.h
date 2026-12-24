#pragma once

#include <algorithm>
#include <array>
#include <cmath>
#include <vector>

namespace godot {

/// What is blurred has little detail, so it is made small: this is its blur in texels.
constexpr float BLUR_TEXELS = 4.0f;
/// A Gaussian ends here for the eye.
constexpr float BLUR_REACH = 3.0f;

/// An axis-aligned rectangle with elliptic corners.
struct Rounded {
	float left, top, right, bottom;
	/// x and y radius of each corner.
	std::array<std::array<float, 2>, 4> radius;

	/// Whether a place is inside.
	bool covers(float x, float y) const {
		if (x < left || y < top || x >= right || y >= bottom) {
			return false;
		}
		for (int i = 0; i < 4; i++) {
			const float rx = radius[i][0], ry = radius[i][1];
			const float dx = i == 1 || i == 2 ? x - (right - rx) : (left + rx) - x;
			const float dy = i >= 2 ? y - (bottom - ry) : (top + ry) - y;
			if (rx > 0.0f && ry > 0.0f && dx > 0.0f && dy > 0.0f && std::hypot(dx / rx, dy / ry) > 1.0f) {
				return false;
			}
		}
		return true;
	}

	/// Which part of the pixel with this centre is inside.
	float coverage(float x, float y) const {
		if (right <= left || bottom <= top) {
			return 0.0f;
		}
		// Straight edges cover exactly the part of the pixel that they cut off.
		const auto covered = [](float at, float from, float to) { return std::clamp(std::min(at + 0.5f, to) - std::max(at - 0.5f, from), 0.0f, 1.0f); };
		const float box = covered(x, left, right) * covered(y, top, bottom);
		for (int i = 0; i < 4; i++) {
			const float rx = radius[i][0], ry = radius[i][1];
			if (rx <= 0.0f || ry <= 0.0f) {
				continue;
			}
			const bool at_right = i == 1 || i == 2;
			const bool at_bottom = i >= 2;
			const float dx = at_right ? x - (right - rx) : (left + rx) - x;
			const float dy = at_bottom ? y - (bottom - ry) : (top + ry) - y;
			if (dx <= 0.0f || dy <= 0.0f) {
				continue;
			}
			// Distance to the ellipse, exact for a circle.
			const float length = std::hypot(dx / rx, dy / ry);
			const float slope = std::hypot(dx / (rx * rx), dy / (ry * ry)) / length;
			return std::min(box, std::clamp(0.5f - (length - 1.0f) / slope, 0.0f, 1.0f));
		}
		return box;
	}
};

inline void blur_line(const float *from, float *to, int count, int stride, const std::vector<float> &kernel) {
	const int reach = int(kernel.size()) - 1;
	for (int i = 0; i < count; i++) {
		float sum = from[i * stride] * kernel[0];
		for (int k = 1; k <= reach; k++) {
			sum += kernel[size_t(k)] * ((i >= k ? from[(i - k) * stride] : 0.0f) + (i + k < count ? from[(i + k) * stride] : 0.0f));
		}
		to[i * stride] = sum;
	}
}

/// Blurs one channel in place. Outside of it everything is 0.
inline void blur(std::vector<float> &alpha, int width, int height, float sigma) {
	std::vector<float> kernel(size_t(std::ceil(sigma * BLUR_REACH)) + 1);
	float sum = 0.0f;
	for (size_t i = 0; i < kernel.size(); i++) {
		kernel[i] = std::exp(-float(i * i) / (2.0f * sigma * sigma));
		sum += i == 0 ? kernel[i] : 2.0f * kernel[i];
	}
	for (float &weight : kernel) {
		weight /= sum;
	}
	std::vector<float> between(alpha.size());
	for (int y = 0; y < height; y++) {
		blur_line(&alpha[size_t(y * width)], &between[size_t(y * width)], width, 1, kernel);
	}
	for (int x = 0; x < width; x++) {
		blur_line(&between[size_t(x)], &alpha[size_t(x)], height, width, kernel);
	}
}

} // namespace godot
