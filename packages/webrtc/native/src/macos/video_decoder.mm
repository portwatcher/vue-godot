// H.264 with VideoToolbox. The decoder writes BGRA into memory that Metal can read, so nothing copies the pictures.
#include "../video_decoder.h"

#import <Accelerate/Accelerate.h>
#import <CoreMedia/CoreMedia.h>
#import <CoreVideo/CoreVideo.h>
#import <Foundation/Foundation.h>
#import <Metal/Metal.h>
#import <VideoToolbox/VideoToolbox.h>

#include <algorithm>
#include <cstring>
#include <map>
#include <vector>

namespace {

using Bytes = std::vector<uint8_t>;

enum NalType { NAL_SLICE = 1,
	NAL_KEY_SLICE = 5,
	NAL_SEQUENCE = 7,
	NAL_PICTURE = 8,
	NAL_DELIMITER = 9 };

/// What a stream can have of each, and how long one can be.
constexpr uint32_t MAX_SEQUENCES = 32;
constexpr uint32_t MAX_PICTURES = 256;
constexpr size_t MAX_SET = 4096;

/// The parameters of a picture belong to those of a sequence.
struct PictureSet {
	uint32_t sequence;
	Bytes data;
};

struct Decoder {
	const VgwOutput *output = nullptr;
	/// By their numbers. A new one takes the place of the old one with the same number.
	std::map<uint32_t, Bytes> sequences;
	std::map<uint32_t, PictureSet> pictures;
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

/// Reads the numbers at the start of a NAL unit. After its end there are only ones, so each number ends.
class Numbers {
	const uint8_t *data;
	const uint8_t *end;
	uint32_t zeros = 0;
	uint32_t byte = 0;
	int left = 0;

	uint32_t bit() {
		if (left == 0) {
			// Two zeros and a 3 stand for the two zeros.
			if (data < end && zeros >= 2 && *data == 3) {
				data++;
				zeros = 0;
			}
			byte = data < end ? *data++ : 0xff;
			zeros = byte == 0 ? zeros + 1 : 0;
			left = 8;
		}
		return (byte >> --left) & 1;
	}

public:
	/// `skip` is the number of bytes before the first number.
	Numbers(const uint8_t *data, size_t length, size_t skip) :
			data(data + std::min(skip, length)), end(data + length) {}

	/// Exp-Golomb.
	uint32_t next() {
		int count = 0;
		while (count < 32 && !bit()) {
			count++;
		}
		uint64_t value = 1;
		for (int index = 0; index < count; index++) {
			value = value << 1 | bit();
		}
		return uint32_t(value - 1);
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
	const auto used = decoder.pictures.find(picture);
	if (used == decoder.pictures.end() || decoder.sequences.count(used->second.sequence) == 0) {
		return false;
	}
	const uint32_t sequence = used->second.sequence;
	std::vector<Bytes> sets = { decoder.sequences[sequence] };
	// The slices of one picture can use several, and later ones too.
	for (const auto &[number, set] : decoder.pictures) {
		if (set.sequence == sequence) {
			sets.push_back(set.data);
		}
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
		bool has_picture = false;
		uint32_t picture = 0;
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
				// The profile and the level come before the number of a sequence.
				Numbers numbers(data + begin, end - begin, type == NAL_SEQUENCE ? 4 : 1);
				const uint32_t number = numbers.next();
				if (end - begin > MAX_SET || number >= (type == NAL_SEQUENCE ? MAX_SEQUENCES : MAX_PICTURES)) {
					return false;
				}
				if (type == NAL_SEQUENCE) {
					decoder.sequences[number].assign(data + begin, data + end);
				} else {
					decoder.pictures[number] = { numbers.next(), Bytes(data + begin, data + end) };
				}
			} else if (type != NAL_DELIMITER) {
				if (!has_picture && (type == NAL_SLICE || type == NAL_KEY_SLICE)) {
					// After the place and the kind of the slice.
					Numbers numbers(data + begin, end - begin, 1);
					numbers.next();
					numbers.next();
					picture = numbers.next();
					has_picture = true;
				}
				const uint32_t size = CFSwapInt32HostToBig(uint32_t(end - begin));
				const uint8_t *bytes = reinterpret_cast<const uint8_t *>(&size);
				slices.insert(slices.end(), bytes, bytes + sizeof(size));
				slices.insert(slices.end(), data + begin, data + end);
			}
		}
		if (!has_picture) {
			return true;
		}
		if (!start(decoder, picture)) {
			return false;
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
