// H.264 with VideoToolbox. The decoder writes BGRA into memory that Metal can read, so nothing copies the pictures.
#include "../h264.h"
#include "../video_decoder.h"

#import <Accelerate/Accelerate.h>
#import <CoreMedia/CoreMedia.h>
#import <CoreVideo/CoreVideo.h>
#import <Foundation/Foundation.h>
#import <Metal/Metal.h>
#import <VideoToolbox/VideoToolbox.h>

#include <cstring>
#include <vector>

namespace {

using h264::Bytes;

struct Decoder {
	const VgwOutput *output = nullptr;
	h264::Parameters parameters;
	/// What the session works with: a sequence and all its picture parameters.
	std::vector<Bytes> sets;
	CMVideoFormatDescriptionRef format = nullptr;
	VTDecompressionSessionRef session = nullptr;

	void stop() {
		if (session) {
			VTDecompressionSessionWaitForAsynchronousFrames(session);
			VTDecompressionSessionInvalidate(session);
			CFRelease(session);
			session = nullptr;
		}
		if (format) {
			CFRelease(format);
			format = nullptr;
		}
		sets.clear();
	}
};

void decoded(void *reference, void *, OSStatus status, VTDecodeInfoFlags, CVImageBufferRef image, CMTime time, CMTime) {
	const VgwOutput *output = static_cast<Decoder *>(reference)->output;
	if (status != noErr || !image) {
		vgw_decoded(output, nullptr, time.value, 0, 0);
		return;
	}
	CVPixelBufferRetain(image);
	vgw_decoded(output, image, time.value, uint32_t(CVPixelBufferGetWidth(image)), uint32_t(CVPixelBufferGetHeight(image)));
}

/// Gets the session ready for a slice with these picture parameters.
bool start(Decoder &decoder, uint32_t picture) {
	const std::vector<Bytes> sets = decoder.parameters.get(picture);
	if (sets.empty()) {
		return false;
	}
	if (decoder.session && sets == decoder.sets) {
		return true;
	}
	std::vector<const uint8_t *> starts;
	std::vector<size_t> sizes;
	for (const Bytes &set : sets) {
		starts.push_back(set.data());
		sizes.push_back(set.size());
	}
	CMVideoFormatDescriptionRef format = nullptr;
	if (CMVideoFormatDescriptionCreateFromH264ParameterSets(nullptr, sets.size(), starts.data(), sizes.data(), 4, &format) != noErr) {
		return false;
	}
	const CMVideoDimensions size = CMVideoFormatDescriptionGetDimensions(format);
	if (int64_t(size.width) * size.height > VGW_MAX_PIXELS) {
		CFRelease(format);
		return false;
	}
	// More picture parameters in the middle of a stream: the pictures before are still needed.
	const bool goes_on = decoder.session && sets[0] == decoder.sets[0] && VTDecompressionSessionCanAcceptFormatDescription(decoder.session, format);
	if (goes_on) {
		CFRelease(decoder.format);
	} else {
		decoder.stop();
	}
	decoder.format = format;
	decoder.sets = sets;
	if (goes_on) {
		return true;
	}
	NSDictionary *pixels = @{
		(id)kCVPixelBufferPixelFormatTypeKey : @(kCVPixelFormatType_32BGRA),
		(id)kCVPixelBufferIOSurfacePropertiesKey : @{},
		(id)kCVPixelBufferMetalCompatibilityKey : @YES,
	};
	const VTDecompressionOutputCallbackRecord callback = { decoded, &decoder };
	if (VTDecompressionSessionCreate(nullptr, decoder.format, nullptr, (__bridge CFDictionaryRef)pixels, &callback, &decoder.session) != noErr) {
		decoder.session = nullptr;
		return false;
	}
	VTSessionSetProperty(decoder.session, kVTDecompressionPropertyKey_RealTime, kCFBooleanTrue);
	return true;
}

void *open_decoder(const VgwOutput *output) {
	Decoder *decoder = new Decoder;
	decoder->output = output;
	return decoder;
}

bool decode(void *handle, const uint8_t *data, size_t length, int64_t ticks) {
	@autoreleasepool {
		Decoder &decoder = *static_cast<Decoder *>(handle);
		h264::Parameters::Unit unit;
		if (!decoder.parameters.read(data, length, unit)) {
			return false;
		}
		if (!unit.has_picture) {
			return true;
		}
		if (!start(decoder, unit.picture)) {
			return false;
		}
		// VideoToolbox wants the size before each part, not a start code.
		Bytes slices;
		slices.reserve(length + 16);
		for (const h264::Part &part : unit.parts) {
			const uint32_t size = CFSwapInt32HostToBig(uint32_t(part.size));
			const uint8_t *bytes = reinterpret_cast<const uint8_t *>(&size);
			slices.insert(slices.end(), bytes, bytes + sizeof(size));
			slices.insert(slices.end(), part.data, part.data + part.size);
		}
		CMBlockBufferRef block = nullptr;
		CMSampleBufferRef sample = nullptr;
		const size_t size = slices.size();
		const CMSampleTimingInfo timing = { kCMTimeInvalid, CMTimeMake(ticks, 90000), kCMTimeInvalid };
		bool done = CMBlockBufferCreateWithMemoryBlock(nullptr, nullptr, size, nullptr, nullptr, 0, size, kCMBlockBufferAssureMemoryNowFlag, &block) == noErr &&
				CMBlockBufferReplaceDataBytes(slices.data(), block, 0, size) == noErr &&
				CMSampleBufferCreateReady(nullptr, block, decoder.format, 1, 1, &timing, 1, &size, &sample) == noErr;
		if (done) {
			const VTDecodeFrameFlags flags = kVTDecodeFrame_EnableAsynchronousDecompression | kVTDecodeFrame_1xRealTimePlayback;
			done = VTDecompressionSessionDecodeFrame(decoder.session, sample, flags, nullptr, nullptr) == noErr;
		}
		if (sample) {
			CFRelease(sample);
		}
		if (block) {
			CFRelease(block);
		}
		return done;
	}
}

void close_decoder(void *handle) {
	Decoder *decoder = static_cast<Decoder *>(handle);
	decoder->stop();
	delete decoder;
}

void release_image(void *image) {
	CVPixelBufferRelease(static_cast<CVPixelBufferRef>(image));
}

} // namespace

const VgwDecoder *system_decoder() {
	static const VgwDecoder decoder = { open_decoder, decode, close_decoder, release_image };
	return &decoder;
}

Pixels *ready_pixels(void *) {
	return nullptr;
}

bool copy_image(void *handle, uint8_t *out, uint32_t width, uint32_t height) {
	CVPixelBufferRef image = static_cast<CVPixelBufferRef>(handle);
	if (CVPixelBufferLockBaseAddress(image, kCVPixelBufferLock_ReadOnly) != kCVReturnSuccess) {
		return false;
	}
	const vImage_Buffer from = { CVPixelBufferGetBaseAddress(image), height, width, CVPixelBufferGetBytesPerRow(image) };
	const vImage_Buffer to = { out, height, width, size_t(width) * 4 };
	const uint8_t order[] = { 2, 1, 0, 3 };
	const bool done = vImagePermuteChannels_ARGB8888(&from, &to, order, kvImageNoFlags) == kvImageNoError;
	CVPixelBufferUnlockBaseAddress(image, kCVPixelBufferLock_ReadOnly);
	return done;
}

bool ImageTextures::fits(const char *driver) {
	return std::strcmp(driver, "metal") == 0;
}

ImageTextures::Made ImageTextures::make(void *image, uint64_t device, uint32_t width, uint32_t height) {
	@autoreleasepool {
		CVMetalTextureCacheRef textures = static_cast<CVMetalTextureCacheRef>(cache);
		if (!textures) {
			if (CVMetalTextureCacheCreate(nullptr, nullptr, (__bridge id<MTLDevice>)reinterpret_cast<void *>(device), nullptr, &textures) != kCVReturnSuccess) {
				return {};
			}
			cache = textures;
		}
		CVMetalTextureCacheFlush(textures, 0);
		CVMetalTextureRef texture = nullptr;
		if (CVMetalTextureCacheCreateTextureFromImage(nullptr, textures, static_cast<CVPixelBufferRef>(image), nullptr, MTLPixelFormatBGRA8Unorm, width, height, 0, &texture) != kCVReturnSuccess) {
			return {};
		}
		return { reinterpret_cast<uint64_t>((__bridge void *)CVMetalTextureGetTexture(texture)), texture };
	}
}

void ImageTextures::release(void *owner) {
	if (owner) {
		CFRelease(owner);
	}
}

ImageTextures::~ImageTextures() {
	if (cache) {
		CFRelease(cache);
	}
}
