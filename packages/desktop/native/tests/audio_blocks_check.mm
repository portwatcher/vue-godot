// Checks audio_blocks.mm with a fake microphone (no device, no permission):
// stereo sine buffers of uneven lengths become mono blocks of 20 ms with the
// right count, continuity and level. Prints AUDIO_BLOCKS {json}; exits 1 on a
// failure.
#import <Foundation/Foundation.h>

#include <chrono>
#include <cmath>
#include <string>
#include <vector>

#include "../src/macos/audio_blocks.h"

using namespace vgd_macos;

namespace {

std::vector<std::string> failures;

void check(bool condition, const std::string &what) {
	if (!condition) {
		failures.push_back(what);
	}
}

} // namespace

int main() {
	@autoreleasepool {
		AudioBlocker blocker;
		blocker.configure(48000, 20);
		check(blocker.block_frames() == 960, "48 kHz, 20 ms: 960 frames");
		// One second of a 440 Hz sine, amplitude 0.5 left, the same right but
		// inverted half of the time (the mono mean then halves it).
		const int total = 48000;
		std::vector<float> left(total), right(total);
		for (int i = 0; i < total; i++) {
			left[i] = 0.5f * std::sin(2 * M_PI * 440 * i / 48000.0);
			right[i] = left[i];
		}
		std::vector<float> mono;
		int blocks = 0;
		float last_rms = 0, last_peak = 0;
		const int sizes[] = { 512, 1000, 37, 4096, 333 };
		int offset = 0, turn = 0;
		const auto start = std::chrono::steady_clock::now();
		while (offset < total) {
			const int frames = std::min(sizes[turn++ % 5], total - offset);
			const float *channels[2] = { left.data() + offset, right.data() + offset };
			blocker.push(channels, 2, frames, false, [&](const float *samples, int count, float rms, float peak) {
				check(count == 960, "every block has 960 frames");
				mono.insert(mono.end(), samples, samples + count);
				blocks++;
				last_rms = rms;
				last_peak = peak;
			});
			offset += frames;
		}
		const double us = std::chrono::duration<double, std::micro>(std::chrono::steady_clock::now() - start).count();
		check(blocks == 50, "one second: 50 blocks");
		bool continuous = mono.size() == 48000;
		for (size_t i = 0; continuous && i < mono.size(); i++) {
			continuous = std::fabs(mono[i] - left[i]) < 1e-6f;
		}
		check(continuous, "blocks are continuous and mono = mean of equal channels");
		check(std::fabs(last_rms - 0.5f / std::sqrt(2.0f)) < 0.01f, "rms of a 0.5 sine is about 0.354");
		check(std::fabs(last_peak - 0.5f) < 0.01f, "peak 0.5");
		// Opposite channels cancel in the mono mean.
		AudioBlocker cancel;
		cancel.configure(16000, 10);
		check(cancel.block_frames() == 160, "16 kHz, 10 ms: 160 frames");
		std::vector<float> a(160, 0.25f), b(160, -0.25f);
		const float *pair[2] = { a.data(), b.data() };
		float cancelled_peak = 1;
		cancel.push(pair, 2, 160, false, [&](const float *, int, float, float peak) { cancelled_peak = peak; });
		check(cancelled_peak == 0, "opposite channels: silence");
		// A partial block waits; reset drops it.
		int later = 0;
		cancel.push(pair, 2, 100, false, [&](const float *, int, float, float) { later++; });
		cancel.reset();
		cancel.push(pair, 2, 100, false, [&](const float *, int, float, float) { later++; });
		check(later == 0, "reset drops a partial block");
		NSMutableArray *fails = [NSMutableArray array];
		for (const std::string &failure : failures) {
			[fails addObject:@(failure.c_str())];
		}
		NSDictionary *report = @{ @"failures" : fails, @"blocks" : @(blocks), @"usPerSecondOfAudio" : @(us) };
		NSData *json = [NSJSONSerialization dataWithJSONObject:report options:0 error:nil];
		printf("AUDIO_BLOCKS %s\n", [[NSString alloc] initWithData:json encoding:NSUTF8StringEncoding].UTF8String);
		return failures.empty() ? 0 : 1;
	}
}
