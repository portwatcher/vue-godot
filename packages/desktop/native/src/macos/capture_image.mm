#include "capture_image.h"

#import <ImageIO/ImageIO.h>

#include <cmath>
#include <cstdlib>

namespace vgd_macos {

CaptureSize capture_fit(double source_width, double source_height, int max_width, int max_height) {
	if (!(source_width > 0) || !(source_height > 0)) {
		return { 1, 1 };
	}
	const double box_width = max_width > 0 ? max_width : source_width;
	const double box_height = max_height > 0 ? max_height : source_height;
	const double scale = std::fmin(1.0, std::fmin(box_width / source_width, box_height / source_height));
	const int width = (int)std::lround(source_width * scale);
	const int height = (int)std::lround(source_height * scale);
	return { width < 1 ? 1 : width, height < 1 ? 1 : height };
}

std::vector<uint8_t> luma_grid(CGImageRef image, int columns, int rows) {
	std::vector<uint8_t> grid;
	if (image == nullptr || columns < 1 || rows < 1) {
		return grid;
	}
	const size_t width = CGImageGetWidth(image);
	const size_t height = CGImageGetHeight(image);
	if (width == 0 || height == 0) {
		return grid;
	}
	// The whole picture in 8-bit grey once (a 640 x 360 picture is 230 KB),
	// then exact cell means: a strong downscale by Core Graphics would
	// sample, not average.
	std::vector<uint8_t> pixels(width * height);
	CGColorSpaceRef grey = CGColorSpaceCreateDeviceGray();
	CGContextRef context = CGBitmapContextCreate(pixels.data(), width, height, 8, width, grey, kCGImageAlphaNone);
	CGColorSpaceRelease(grey);
	if (context == nullptr) {
		return grid;
	}
	CGContextSetInterpolationQuality(context, kCGInterpolationNone);
	CGContextDrawImage(context, CGRectMake(0, 0, width, height), image);
	CGContextRelease(context);
	grid.resize((size_t)columns * rows);
	for (int row = 0; row < rows; row++) {
		const size_t top = height * row / rows;
		const size_t bottom = std::max(top + 1, height * (row + 1) / rows);
		for (int column = 0; column < columns; column++) {
			const size_t left = width * column / columns;
			const size_t right = std::max(left + 1, width * (column + 1) / columns);
			uint64_t sum = 0;
			for (size_t y = top; y < bottom && y < height; y++) {
				const uint8_t *line = pixels.data() + y * width;
				for (size_t x = left; x < right && x < width; x++) {
					sum += line[x];
				}
			}
			const uint64_t count = (uint64_t)(std::min(bottom, height) - top) * (std::min(right, width) - left);
			grid[(size_t)row * columns + column] = (uint8_t)(count > 0 ? (sum + count / 2) / count : 0);
		}
	}
	return grid;
}

double luma_change(const std::vector<uint8_t> &a, const std::vector<uint8_t> &b) {
	if (a.empty() || a.size() != b.size()) {
		return -1;
	}
	uint64_t sum = 0;
	for (size_t i = 0; i < a.size(); i++) {
		sum += (uint64_t)std::abs((int)a[i] - (int)b[i]);
	}
	return (double)sum / (double)a.size();
}

NSData *encode_image(CGImageRef image, bool jpeg, double quality) {
	if (image == nullptr) {
		return nil;
	}
	NSMutableData *data = [NSMutableData data];
	CFStringRef type = jpeg ? CFSTR("public.jpeg") : CFSTR("public.png");
	CGImageDestinationRef destination = CGImageDestinationCreateWithData((__bridge CFMutableDataRef)data, type, 1, nullptr);
	if (destination == nullptr) {
		return nil;
	}
	NSDictionary *properties = jpeg
			? @{ (__bridge NSString *)kCGImageDestinationLossyCompressionQuality : @(std::fmin(1.0, std::fmax(0.0, quality))) }
			: @{};
	CGImageDestinationAddImage(destination, image, (__bridge CFDictionaryRef)properties);
	const bool ok = CGImageDestinationFinalize(destination);
	CFRelease(destination);
	return ok ? data : nil;
}

} // namespace vgd_macos
