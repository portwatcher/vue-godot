// The decoder of macOS with streams from the encoder of macOS. `npm run test:decoder` builds and runs this without Godot.
// With the name of a file it writes the streams there, for the decoders of other systems.
#include "decoder_cases.h"

#import <Foundation/Foundation.h>
#import <VideoToolbox/VideoToolbox.h>

static void encoded(void *stream, void *, OSStatus status, VTEncodeInfoFlags, CMSampleBufferRef sample) {
	if (status != noErr || !sample) {
		return;
	}
	Unit unit;
	CFArrayRef attachments = CMSampleBufferGetSampleAttachmentsArray(sample, false);
	const bool is_key = !attachments || !CFDictionaryContainsKey((CFDictionaryRef)CFArrayGetValueAtIndex(attachments, 0), kCMSampleAttachmentKey_NotSync);
	for (size_t index = 0; is_key && index < 2; index++) {
		const uint8_t *set;
		size_t size;
		CMVideoFormatDescriptionGetH264ParameterSetAtIndex(CMSampleBufferGetFormatDescription(sample), index, &set, &size, nullptr, nullptr);
		unit.emplace_back(set, set + size);
	}
	CMBlockBufferRef block = CMSampleBufferGetDataBuffer(sample);
	Bytes data(CMBlockBufferGetDataLength(block));
	CMBlockBufferCopyDataBytes(block, 0, data.size(), data.data());
	for (size_t at = 0; at + 4 <= data.size();) {
		const size_t size = size_t(data[at]) << 24 | data[at + 1] << 16 | data[at + 2] << 8 | data[at + 3];
		unit.emplace_back(data.begin() + at + 4, data.begin() + at + 4 + size);
		at += 4 + size;
	}
	static_cast<std::vector<Unit> *>(stream)->push_back(unit);
}

static std::vector<Unit> encode(int width, int height, int count) {
	std::vector<Unit> stream;
	VTCompressionSessionRef session = nullptr;
	if (VTCompressionSessionCreate(nullptr, width, height, kCMVideoCodecType_H264, nullptr, nullptr, nullptr, encoded, &stream, &session) != noErr) {
		return stream;
	}
	VTSessionSetProperty(session, kVTCompressionPropertyKey_AllowFrameReordering, kCFBooleanFalse);
	for (int index = 0; index < count; index++) {
		CVPixelBufferRef image = nullptr;
		CVPixelBufferCreate(nullptr, width, height, kCVPixelFormatType_32BGRA, nullptr, &image);
		CVPixelBufferLockBaseAddress(image, 0);
		uint8_t *data = static_cast<uint8_t *>(CVPixelBufferGetBaseAddress(image));
		const size_t row = CVPixelBufferGetBytesPerRow(image);
		for (size_t at = 0; at < row * height; at++) {
			data[at] = uint8_t(at % row / 4 + at / row + index * 7);
		}
		CVPixelBufferUnlockBaseAddress(image, 0);
		VTCompressionSessionEncodeFrame(session, image, CMTimeMake(index * 3000, 90000), kCMTimeInvalid, nullptr, nullptr, nullptr);
		CVPixelBufferRelease(image);
	}
	VTCompressionSessionCompleteFrames(session, kCMTimeInvalid);
	VTCompressionSessionInvalidate(session);
	CFRelease(session);
	return stream;
}

/// For each of the four streams the number of its units, for each unit the one of its parts, and for each part its bytes.
static void write(const Streams &streams, const char *name) {
	FILE *file = fopen(name, "wb");
	const auto put = [&](size_t number) {
		const uint32_t value = uint32_t(number);
		fwrite(&value, sizeof(value), 1, file);
	};
	for (const std::vector<Unit> *stream : { &streams.stream, &streams.other, &streams.large, &streams.huge }) {
		put(stream->size());
		for (const Unit &unit : *stream) {
			put(unit.size());
			for (const Bytes &part : unit) {
				put(part.size());
				fwrite(part.data(), 1, part.size(), file);
			}
		}
	}
	fclose(file);
}

int main(int count, char **names) {
	const Streams streams = { encode(640, 360, 20), encode(320, 180, 20), encode(4096, 2304, 2), encode(8192, 4320, 1) };
	if (streams.stream.size() != 20 || streams.other.size() != 20 || streams.stream[0].size() < 3) {
		printf("skipped: this computer has no H.264 encoder\n");
		return 0;
	}
	if (count > 1) {
		write(streams, names[1]);
	} else {
		run_cases(streams);
	}
}
