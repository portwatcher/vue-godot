// H.264 with VideoToolbox. The decoder writes BGRA into memory that Metal can read, so nothing copies the pictures.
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

using Bytes = std::vector<uint8_t>;

enum NalType { NAL_SEQUENCE = 7,
	NAL_PICTURE = 8,
	NAL_DELIMITER = 9 };

struct Decoder {
	const VgwOutput *output = nullptr;
	Bytes sequence;
	Bytes picture;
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

bool start(Decoder &decoder) {
	decoder.stop();
	const uint8_t *sets[] = { decoder.sequence.data(), decoder.picture.data() };
	const size_t sizes[] = { decoder.sequence.size(), decoder.picture.size() };
	if (CMVideoFormatDescriptionCreateFromH264ParameterSets(nullptr, 2, sets, sizes, 4, &decoder.format) != noErr) {
		decoder.format = nullptr;
		return false;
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

/// The place of the next start code, or the end.
size_t next_start(const uint8_t *data, size_t length, size_t from) {
	for (size_t at = from; at + 3 <= length; at++) {
		if (data[at] == 0 && data[at + 1] == 0 && data[at + 2] == 1) {
			return at;
		}
	}
	return length;
}

void *open_decoder(const VgwOutput *output) {
	Decoder *decoder = new Decoder;
	decoder->output = output;
	return decoder;
}

bool decode(void *handle, const uint8_t *data, size_t length, int64_t ticks) {
	@autoreleasepool {
		Decoder &decoder = *static_cast<Decoder *>(handle);
		// VideoToolbox wants the size before each part, not a start code.
		Bytes slices;
		bool changed = false;
		for (size_t at = next_start(data, length, 0); at < length;) {
			const size_t begin = at + 3;
			at = next_start(data, length, begin);
			size_t end = at;
			// The zero of a start code with four bytes.
			while (end > begin && data[end - 1] == 0) {
				end--;
			}
			if (end == begin) {
				continue;
			}
			const int type = data[begin] & 31;
			if (type == NAL_SEQUENCE || type == NAL_PICTURE) {
				Bytes &set = type == NAL_SEQUENCE ? decoder.sequence : decoder.picture;
				if (set.size() != end - begin || std::memcmp(set.data(), data + begin, end - begin) != 0) {
					set.assign(data + begin, data + end);
					changed = true;
				}
			} else if (type != NAL_DELIMITER) {
				const uint32_t size = CFSwapInt32HostToBig(uint32_t(end - begin));
				const uint8_t *bytes = reinterpret_cast<const uint8_t *>(&size);
				slices.insert(slices.end(), bytes, bytes + sizeof(size));
				slices.insert(slices.end(), data + begin, data + end);
			}
		}
		if (decoder.sequence.empty() || decoder.picture.empty()) {
			return false;
		}
		if ((changed || !decoder.session) && !start(decoder)) {
			return false;
		}
		if (slices.empty()) {
			return true;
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
