// The memory for the pictures of the decoder of Android, without Godot.
#pragma once

#include "../src/video_decoder.h"

#include <vector>

struct Pixels {
	std::vector<uint8_t> data;
};

Pixels *new_pixels(size_t size, uint8_t *&data) {
	Pixels *pixels = new Pixels{ std::vector<uint8_t>(size) };
	data = pixels->data.data();
	return pixels;
}

void free_pixels(Pixels *pixels) {
	delete pixels;
}
