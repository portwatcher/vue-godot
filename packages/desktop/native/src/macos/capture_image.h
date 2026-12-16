// Image steps of a screen capture that need no screen: the output size, a
// small brightness grid to tell whether the screen changed, and the encoding.
// They run on the capture queue, never on the main thread. Checked and timed
// on synthetic pictures by native/tests/capture_image_check.mm.
#pragma once

#import <CoreGraphics/CoreGraphics.h>
#import <Foundation/Foundation.h>

#include <cstdint>
#include <vector>

namespace vgd_macos {

struct CaptureSize {
	int width;
	int height;
};

// The largest size inside max_width x max_height with the source's aspect
// ratio, at least 1 x 1 (a source smaller than the box keeps its size).
CaptureSize capture_fit(double source_width, double source_height, int max_width, int max_height);

// Mean brightness (Rec. 709 luma, 0..255) of each cell of a columns x rows
// grid, row by row from the top-left; every pixel counts once. Empty when
// the image cannot be read.
std::vector<uint8_t> luma_grid(CGImageRef image, int columns, int rows);

// Mean absolute difference of two grids of the same size (0..255); -1 when
// they cannot be compared.
double luma_change(const std::vector<uint8_t> &a, const std::vector<uint8_t> &b);

// JPEG (quality 0..1) or PNG bytes of the image; nil on failure.
NSData *encode_image(CGImageRef image, bool jpeg, double quality);

} // namespace vgd_macos
