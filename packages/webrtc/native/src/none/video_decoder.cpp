// A system without a decoder: the sound plays, and there is no picture.
#include "../video_decoder.h"

const VgwDecoder *system_decoder() {
	return nullptr;
}

Pixels *ready_pixels(void *) {
	return nullptr;
}
