// What each system has to give for pictures. There is one file for each in the folder with its name.
#pragma once

#include "core.h"

/// Null when this build has no decoder.
const VgwDecoder *system_decoder();

/// Copies an image of the decoder as RGBA, 8 bits each.
bool copy_image(void *image, uint8_t *out, uint32_t width, uint32_t height);

/// Makes textures on the memory of the decoder, for the render thread.
class ImageTextures {
	void *cache = nullptr;

public:
	struct Made {
		/// For `RenderingDevice.texture_create_from_extension()`, or 0.
		uint64_t handle = 0;
		/// Has to live as long as the texture: `release()`.
		void *owner = nullptr;
	};

	/// Whether Godot draws with a driver that can take such textures.
	static bool fits(const char *driver);
	Made make(void *image, uint64_t device, uint32_t width, uint32_t height);
	static void release(void *owner);
	~ImageTextures();
};
