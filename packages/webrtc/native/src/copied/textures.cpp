// A system where Godot cannot draw with the memory of the decoder. Each picture is copied to the graphics processor.
#include "../video_decoder.h"

bool copy_image(void *, uint8_t *, uint32_t, uint32_t) {
	return false;
}

bool ImageTextures::fits(const char *) {
	return false;
}

ImageTextures::Made ImageTextures::make(void *, uint64_t, uint32_t, uint32_t) {
	return {};
}

void ImageTextures::release(void *) {
}

ImageTextures::~ImageTextures() {
}
