// A system without a decoder: the sound plays, and there is no picture.
#include "../video_decoder.h"

const VgwDecoder *system_decoder() {
	return nullptr;
}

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
