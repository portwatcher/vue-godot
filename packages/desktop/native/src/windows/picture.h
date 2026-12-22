// Image steps of a screen capture on Windows that need no Windows: the output
// size, the reduced picture and the brightness grid.
// native/tests/windows_picture_check.cpp checks them on any host.
#pragma once

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstdlib>
#include <vector>

namespace vgd_windows {

struct PictureSize {
	int width;
	int height;
};

/** The largest size in the box with the source's aspect ratio, never larger than the source. */
inline PictureSize picture_fit(int width, int height, int max_width, int max_height) {
	const double scale = std::min({ 1.0, double(max_width) / width, double(max_height) / height });
	return { std::max(1, static_cast<int>(std::lround(width * scale))), std::max(1, static_cast<int>(std::lround(height * scale))) };
}

/** Nearest pixels of a BGRA8 picture as RGB8 (out: size.width * size.height * 3 bytes). */
inline void reduce_bgra(const uint8_t *pixels, size_t pitch, int width, int height, PictureSize size, uint8_t *out) {
	for (int y = 0; y < size.height; ++y) {
		const uint8_t *row = pixels + static_cast<size_t>(int64_t(2 * y + 1) * height / (2 * size.height)) * pitch;
		for (int x = 0; x < size.width; ++x) {
			const uint8_t *pixel = row + 4 * (int64_t(2 * x + 1) * width / (2 * size.width));
			*out++ = pixel[2];
			*out++ = pixel[1];
			*out++ = pixel[0];
		}
	}
}

/** Mean brightness (0..255) of each cell, row by row from the top-left. */
inline std::vector<uint8_t> picture_grid(const uint8_t *rgb, PictureSize size, int columns, int rows) {
	std::vector<uint8_t> grid(static_cast<size_t>(columns) * rows);
	for (int row = 0; row < rows; ++row) {
		const int y0 = row * size.height / rows;
		const int y1 = std::max(y0 + 1, (row + 1) * size.height / rows);
		for (int column = 0; column < columns; ++column) {
			const int x0 = column * size.width / columns;
			const int x1 = std::max(x0 + 1, (column + 1) * size.width / columns);
			uint64_t sum = 0;
			for (int y = y0; y < y1; ++y) {
				for (int x = x0; x < x1; ++x) {
					const uint8_t *pixel = rgb + (static_cast<size_t>(y) * size.width + x) * 3;
					sum += 77 * pixel[0] + 150 * pixel[1] + 29 * pixel[2];
				}
			}
			const uint64_t weight = 256ull * (x1 - x0) * (y1 - y0);
			grid[static_cast<size_t>(row) * columns + column] = static_cast<uint8_t>((sum + weight / 2) / weight);
		}
	}
	return grid;
}

/** Mean absolute difference of two grids (0..255); -1 when they cannot be compared. */
inline double picture_change(const std::vector<uint8_t> &a, const std::vector<uint8_t> &b) {
	if (a.empty() || a.size() != b.size()) {
		return -1;
	}
	uint64_t sum = 0;
	for (size_t i = 0; i < a.size(); ++i) {
		sum += static_cast<uint64_t>(std::abs(int(a[i]) - int(b[i])));
	}
	return double(sum) / double(a.size());
}

} // namespace vgd_windows
