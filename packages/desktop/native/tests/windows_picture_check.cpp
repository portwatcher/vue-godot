// Checks src/windows/picture.h (npm run check:windows-picture). Prints
// `WINDOWS_PICTURE {json}`.
#include "../src/windows/picture.h"

#include <cstdio>
#include <string>

using namespace vgd_windows;

static std::string failures;

static void check(bool ok, const char *name) {
	if (!ok) {
		failures += (failures.empty() ? "\"" : ",\"") + std::string(name) + "\"";
	}
}

int main() {
	const PictureSize wide = picture_fit(3840, 2160, 640, 360);
	check(wide.width == 640 && wide.height == 360, "fit 16:9");
	const PictureSize tall = picture_fit(1000, 2000, 640, 360);
	check(tall.width == 180 && tall.height == 360, "fit a tall window");
	const PictureSize small = picture_fit(1, 1, 640, 360);
	check(small.width == 1 && small.height == 1, "a small source keeps its size");

	// 4 x 2 BGRA with padding in each row: left half blue, right half red.
	std::vector<uint8_t> bgra(2 * 20, 9);
	for (int y = 0; y < 2; ++y) {
		for (int x = 0; x < 4; ++x) {
			uint8_t *pixel = bgra.data() + y * 20 + x * 4;
			pixel[0] = x < 2 ? 255 : 0;
			pixel[1] = 0;
			pixel[2] = x < 2 ? 0 : 255;
		}
	}
	uint8_t rgb[6];
	reduce_bgra(bgra.data(), 20, 4, 2, { 2, 1 }, rgb);
	check(rgb[0] == 0 && rgb[2] == 255 && rgb[3] == 255 && rgb[5] == 0, "BGRA to RGB with a pitch");

	const PictureSize odd = { 641, 357 };
	const auto grid = [&](uint8_t value) {
		const std::vector<uint8_t> flat(size_t(odd.width) * odd.height * 3, value);
		return picture_grid(flat.data(), odd, 16, 9);
	};
	const auto fifty = grid(50);
	check(fifty == std::vector<uint8_t>(144, 50), "flat grid");
	check(picture_change({}, fifty) == -1, "no earlier grid");
	check(picture_change(fifty, grid(52)) == 2, "change of 2");
	const uint8_t red[3] = { 255, 0, 0 };
	check(picture_grid(red, { 1, 1 }, 16, 9) == std::vector<uint8_t>(144, 77), "one red pixel fills every cell");

	std::printf("WINDOWS_PICTURE {\"failures\":[%s]}\n", failures.c_str());
	return failures.empty() ? 0 : 1;
}
