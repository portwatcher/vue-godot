// Checks and times capture_image.mm on synthetic pictures (no screen, no
// permission): the output size, the brightness grid, the change measure and
// the JPEG encoding of a 640 x 360 picture, the size the capture produces.
// Prints CAPTURE_IMAGE {json}; exits 1 on a failure.
#import <CoreGraphics/CoreGraphics.h>
#import <Foundation/Foundation.h>

#include <chrono>
#include <cstdlib>
#include <string>
#include <vector>

#include "../src/macos/capture_image.h"

using namespace vgd_macos;

namespace {

std::vector<std::string> failures;

void check(bool condition, const std::string &what) {
	if (!condition) {
		failures.push_back(what);
	}
}

// A desktop-like picture: a gradient, a few flat "windows" and some noise
// (text-like detail), BGRA as ScreenCaptureKit delivers it.
CGImageRef make_picture(int width, int height, unsigned seed, int window_shift) {
	std::vector<uint8_t> pixels((size_t)width * height * 4);
	srand(seed);
	for (int y = 0; y < height; y++) {
		for (int x = 0; x < width; x++) {
			uint8_t *p = &pixels[((size_t)y * width + x) * 4];
			int r = 40 + x * 120 / width;
			int g = 60 + y * 100 / height;
			int b = 140;
			const bool in_window = x > 60 + window_shift && x < 360 + window_shift && y > 40 && y < 300;
			if (in_window) {
				r = g = b = 235;
				if ((y / 6) % 3 == 0 && (rand() % 4) != 0) {
					r = g = b = 30; // lines of "text"
				}
			}
			p[0] = (uint8_t)b;
			p[1] = (uint8_t)g;
			p[2] = (uint8_t)r;
			p[3] = 255;
		}
	}
	CGColorSpaceRef rgb = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
	CGContextRef context = CGBitmapContextCreate(pixels.data(), width, height, 8, (size_t)width * 4, rgb,
			kCGImageAlphaPremultipliedFirst | kCGBitmapByteOrder32Little);
	CGColorSpaceRelease(rgb);
	CGImageRef image = CGBitmapContextCreateImage(context);
	CGContextRelease(context);
	return image;
}

double ms_since(std::chrono::steady_clock::time_point start) {
	return std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - start).count();
}

} // namespace

int main() {
	@autoreleasepool {
		const CaptureSize laptop = capture_fit(1728, 1117, 640, 360);
		check(laptop.width == 557 && laptop.height == 360, "fit: 1728x1117 points into 640x360");
		const CaptureSize wide = capture_fit(3840, 2160, 640, 360);
		check(wide.width == 640 && wide.height == 360, "fit: 16:9 into 640x360");
		const CaptureSize small = capture_fit(320, 200, 640, 360);
		check(small.width == 320 && small.height == 200, "fit: no upscaling");
		const CaptureSize tall = capture_fit(1080, 1920, 640, 360);
		check(tall.width == 203 && tall.height == 360, "fit: portrait");

		CGImageRef first = make_picture(640, 360, 1, 0);
		CGImageRef same = make_picture(640, 360, 1, 0);
		CGImageRef moved = make_picture(640, 360, 1, 120);
		const std::vector<uint8_t> a = luma_grid(first, 16, 9);
		const std::vector<uint8_t> b = luma_grid(same, 16, 9);
		const std::vector<uint8_t> c = luma_grid(moved, 16, 9);
		check(a.size() == 144, "grid: 16 x 9 cells");
		check(luma_change(a, b) == 0, "change: identical pictures give 0");
		const double moved_change = luma_change(a, c);
		check(moved_change > 5, "change: a moved window gives a clear change");
		check(luma_change(a, std::vector<uint8_t>(10)) == -1, "change: other sizes cannot be compared");
		check(luma_grid(nullptr, 16, 9).empty(), "grid: no image");

		// Timings: mean of 30 runs each.
		const int runs = 30;
		auto start = std::chrono::steady_clock::now();
		for (int i = 0; i < runs; i++) {
			(void)luma_grid(first, 16, 9);
		}
		const double grid_ms = ms_since(start) / runs;
		size_t jpeg_bytes = 0;
		start = std::chrono::steady_clock::now();
		for (int i = 0; i < runs; i++) {
			NSData *jpeg = encode_image(first, true, 0.7);
			jpeg_bytes = jpeg.length;
		}
		const double jpeg_ms = ms_since(start) / runs;
		NSData *png = encode_image(first, false, 0);
		check(jpeg_bytes > 1000 && jpeg_bytes < 200000, "jpeg: a 640x360 picture encodes to a reasonable size");
		check(png.length > 1000, "png: encodes");
		CGImageRelease(first);
		CGImageRelease(same);
		CGImageRelease(moved);

		NSMutableArray *fails = [NSMutableArray array];
		for (const std::string &failure : failures) {
			[fails addObject:@(failure.c_str())];
		}
		NSDictionary *report = @{
			@"failures" : fails,
			@"movedWindowChange" : @(moved_change),
			@"gridMs640x360" : @(grid_ms),
			@"jpegMs640x360q07" : @(jpeg_ms),
			@"jpegBytes" : @(jpeg_bytes),
			@"pngBytes" : @(png.length),
		};
		NSData *json = [NSJSONSerialization dataWithJSONObject:report options:0 error:nil];
		printf("CAPTURE_IMAGE %s\n", [[NSString alloc] initWithData:json encoding:NSUTF8StringEncoding].UTF8String);
		return failures.empty() ? 0 : 1;
	}
}
