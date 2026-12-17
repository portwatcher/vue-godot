// Checks mic_stream.mm with a fake producer (no device, no permission):
// - the producer path allocates nothing per block (a counting operator new;
//   the per-block copy of the add-on before it is counted as a control);
// - a full queue drops the oldest block and the next block read says how
//   many were dropped;
// - a closed stream takes no block (a tap callback of a stopped engine);
// - across a device change the reader gets the old blocks, the event, then
//   the new blocks, never an old block after the event;
// - interleaved and non-interleaved buffers give the same mono blocks, for
//   float, 16- and 32-bit integer samples and more than two channels, and the
//   integer path allocates nothing either;
// - a closed stream does not report a bad format;
// - a producer per stream, a reader and a controller that changes the
//   device 60 times run at once: the reader gets every device change, in
//   order, each stream's blocks only after its own change, and the chain is
//   empty at the end; scripts/check-mic-stream.mjs also runs this under
//   ThreadSanitizer.
// Prints MIC_STREAM {json}; exits 1 on a failure.
#import <Foundation/Foundation.h>

#include <atomic>
#include <chrono>
#include <cmath>
#include <cstdlib>
#include <new>
#include <string>
#include <thread>
#include <vector>

#include "../src/macos/mic_stream.h"

using namespace vgd_macos;

// Counts operator new on threads that ask for it.
thread_local bool g_count_allocations = false;
std::atomic<int64_t> g_allocations{ 0 };

void *operator new(size_t size) {
	if (g_count_allocations) {
		g_allocations.fetch_add(1);
	}
	void *pointer = std::malloc(size == 0 ? 1 : size);
	if (pointer == nullptr) {
		throw std::bad_alloc();
	}
	return pointer;
}
void operator delete(void *pointer) noexcept { std::free(pointer); }
void operator delete(void *pointer, size_t) noexcept { std::free(pointer); }

namespace {

std::vector<std::string> failures;

void check(bool condition, const std::string &what) {
	if (!condition) {
		failures.push_back(what);
	}
}

// One buffer of `frames` frames where every sample of channel c is value + c * step.
struct Buffer {
	std::vector<std::vector<float>> planes;
	std::vector<const float *> pointers;
	std::vector<float> interleaved;
	const float *interleaved_pointer = nullptr;

	Buffer(int channels, int frames, float value, float step) {
		planes.assign((size_t)channels, std::vector<float>((size_t)frames, 0.0f));
		interleaved.assign((size_t)channels * (size_t)frames, 0.0f);
		for (int c = 0; c < channels; c++) {
			for (int f = 0; f < frames; f++) {
				planes[(size_t)c][(size_t)f] = value + c * step;
				interleaved[(size_t)f * channels + c] = value + c * step;
			}
			pointers.push_back(planes[(size_t)c].data());
		}
		interleaved_pointer = interleaved.data();
	}
};

} // namespace

int main() {
	@autoreleasepool {
		NSMutableDictionary *report = [NSMutableDictionary dictionary];

		// 1. No allocation per block on the producer.
		{
			MicStream stream(48000, 20, 10);
			Buffer buffer(2, 480, 0.25f, 0.0f); // 10 ms
			int64_t queued = 0;
			std::thread producer([&] {
				g_count_allocations = true;
				for (int i = 0; i < 300; i++) { // 3 s: 150 blocks, 140 of them dropped
					queued += stream.push(buffer.pointers.data(), 2, 480, false) ? 1 : 0;
				}
				g_count_allocations = false;
			});
			producer.join();
			const int64_t producer_allocations = g_allocations.exchange(0);
			check(producer_allocations == 0, "producer allocated " + std::to_string(producer_allocations) + " times");
			check(queued == 150, "150 blocks queued, got " + std::to_string(queued));
			check(stream.queued() == 10 && stream.dropped() == 140, "full queue: 10 kept, 140 dropped");
			// Control: the add-on before this change copied each block into a
			// std::vector on the tap thread; the counter sees that.
			AudioBlocker blocker;
			blocker.configure(48000, 20);
			std::thread old_pattern([&] {
				g_count_allocations = true;
				for (int i = 0; i < 300; i++) {
					blocker.push(buffer.pointers.data(), 2, 480, false, [&](const float *mono, int frames, float, float) {
						const std::vector<float> samples(mono, mono + frames);
						(void)samples;
					});
				}
				g_count_allocations = false;
			});
			old_pattern.join();
			const int64_t old_allocations = g_allocations.exchange(0);
			check(old_allocations == 150, "control: the old per-block copy allocates 150 times, got " + std::to_string(old_allocations));
			report[@"producerAllocations"] = @(producer_allocations);
			report[@"oldPatternAllocations"] = @(old_allocations);
		}

		// 2. Drop the oldest; the next block read says how many.
		{
			MicStream stream(1000, 10, 5); // 10 frames per block
			for (int b = 0; b < 15; b++) {
				Buffer buffer(1, 10, (float)b, 0);
				stream.push(buffer.pointers.data(), 1, 10, false);
			}
			MicBlock block;
			std::vector<float> values;
			std::vector<uint64_t> gaps;
			while (stream.pop(block)) {
				values.push_back(block.samples[0]);
				gaps.push_back(block.dropped_before);
			}
			check(values == std::vector<float>({ 10, 11, 12, 13, 14 }), "the newest 5 blocks are kept, in order");
			check(gaps == std::vector<uint64_t>({ 10, 0, 0, 0, 0 }), "the first block read says 10 were dropped before it");
			check(stream.dropped() == 10, "10 dropped in all");
			Buffer more(1, 10, 99, 0);
			stream.push(more.pointers.data(), 1, 10, false);
			check(stream.pop(block) && block.dropped_before == 0 && block.samples[0] == 99, "after a read: no gap");
			// Capacity 1: every drop is carried to the next block.
			MicStream one(1000, 10, 1);
			for (int b = 0; b < 4; b++) {
				Buffer buffer(1, 10, (float)b, 0);
				one.push(buffer.pointers.data(), 1, 10, false);
			}
			check(one.pop(block) && block.samples[0] == 3 && block.dropped_before == 3, "capacity 1: the last block, 3 dropped before it");
			report[@"dropOldest"] = @{ @"kept" : @(values.size()), @"dropped" : @(stream.dropped()) };
		}

		// 3 and 4. A closed stream takes nothing; order across a device change.
		{
			MicChain chain;
			auto first = std::make_shared<MicStream>(1000, 10, 50);
			chain.add_stream(first);
			Buffer old_buffer(1, 10, 1, 0);
			for (int i = 0; i < 3; i++) {
				first->push(old_buffer.pointers.data(), 1, 10, false);
			}
			chain.close_current();
			check(!first->push(old_buffer.pointers.data(), 1, 10, false), "a closed stream takes no block");
			auto second = std::make_shared<MicStream>(2000, 10, 50); // 20 frames
			Buffer new_buffer(1, 20, 2, 0);
			second->push(new_buffer.pointers.data(), 1, 20, false); // the new engine runs before it is chained
			MicEvent changed;
			changed.event = "device-changed";
			changed.sample_rate = 2000;
			chain.add_event(changed);
			chain.add_stream(second);
			first->push(old_buffer.pointers.data(), 1, 10, false); // a late callback of the old engine
			second->push(new_buffer.pointers.data(), 1, 20, false);
			std::vector<std::string> order;
			MicChain::Item item;
			while (chain.next(item)) {
				order.push_back(item.is_event ? item.event.event : (item.block.sample_rate == 1000 ? "old" : "new"));
			}
			check(order == std::vector<std::string>({ "old", "old", "old", "device-changed", "new", "new" }),
					"old blocks, the event, new blocks");
			check(!chain.next(item), "nothing more while the current stream is empty");
			MicEvent lost;
			lost.event = "device-lost";
			chain.add_event(lost);
			check(chain.next(item) && item.is_event && item.event.event == "device-lost", "the end event comes after the last stream");
			NSMutableArray *names = [NSMutableArray array];
			for (const std::string &name : order) {
				[names addObject:@(name.c_str())];
			}
			report[@"order"] = names;
		}

		// 5. Interleaved and non-interleaved give the same blocks.
		{
			MicStream planar(1000, 10, 4);
			MicStream interleaved(1000, 10, 4);
			Buffer buffer(2, 10, 0.6f, -0.4f); // left 0.6, right 0.2: mono 0.4
			planar.push(buffer.pointers.data(), 2, 10, false);
			interleaved.push(&buffer.interleaved_pointer, 2, 10, true);
			MicBlock a;
			MicBlock b;
			check(planar.pop(a) && interleaved.pop(b), "both give a block");
			check(std::fabs(a.samples[0] - 0.4f) < 1e-6 && a.samples == b.samples, "interleaved stereo mixes like planar stereo");

			// 16-bit interleaved stereo, 32-bit planar 4 channels, float planar 6 channels.
			MicStream int16_stream(1000, 10, 4, 2);
			std::vector<int16_t> pcm16(20);
			for (int f = 0; f < 10; f++) {
				pcm16[(size_t)f * 2] = (int16_t)(0.6 * 32768);
				pcm16[(size_t)f * 2 + 1] = (int16_t)(0.2 * 32768);
			}
			const void *pcm16_pointer = pcm16.data();
			int16_stream.push(MicSamples::int16, &pcm16_pointer, 2, 10, true);
			MicBlock c;
			check(int16_stream.pop(c) && std::fabs(c.samples[0] - 0.4f) < 1e-3, "16-bit interleaved stereo: mono 0.4");
			MicStream int32_stream(1000, 10, 4, 4);
			std::vector<std::vector<int32_t>> planes32(4, std::vector<int32_t>(10, (int32_t)(0.5 * 2147483648.0)));
			planes32[3].assign(10, (int32_t)(-0.5 * 2147483648.0));
			std::vector<const void *> pointers32;
			for (auto &plane : planes32) {
				pointers32.push_back(plane.data());
			}
			int32_stream.push(MicSamples::int32, pointers32.data(), 4, 10, false);
			MicBlock d;
			check(int32_stream.pop(d) && std::fabs(d.samples[0] - 0.25f) < 1e-3, "32-bit planar 4 channels: mono 0.25");
			check(!int32_stream.push(MicSamples::int32, pointers32.data(), 5, 10, false), "more integer channels than the device has: refused");
			MicStream six(1000, 10, 4, 6);
			Buffer six_buffer(6, 10, 0.1f, 0.1f); // 0.1 .. 0.6: mono 0.35
			six.push(six_buffer.pointers.data(), 6, 10, false);
			MicBlock e;
			check(six.pop(e) && std::fabs(e.samples[0] - 0.35f) < 1e-6, "float planar 6 channels: mono 0.35");
			check(!six.push(MicSamples::other, reinterpret_cast<const void *const *>(six_buffer.pointers.data()), 6, 10, false), "an unknown sample format queues nothing");

			// The integer path in chunks: a 4096-frame buffer, no allocation.
			MicStream big(48000, 20, 50, 2);
			std::vector<int16_t> long_buffer(4096 * 2, 1000);
			const void *long_pointer = long_buffer.data();
			int64_t allocations = 0;
			std::thread producer([&] {
				g_count_allocations = true;
				for (int i = 0; i < 20; i++) {
					big.push(MicSamples::int16, &long_pointer, 2, 4096, true);
				}
				g_count_allocations = false;
			});
			producer.join();
			allocations = g_allocations.exchange(0);
			check(allocations == 0, "the integer path allocated " + std::to_string(allocations) + " times");
			check(big.queued() == 50 && big.dropped() == 85 - 50, "4096-frame buffers: 85 blocks of 960, 50 kept");
		}

		// A closed stream reports no bad format; an open one does, once.
		{
			MicStream open_stream(1000, 10, 4);
			check(open_stream.mark_bad_format() && !open_stream.mark_bad_format(), "an open stream reports a bad format once");
			MicStream closed_stream(1000, 10, 4);
			closed_stream.close();
			check(!closed_stream.mark_bad_format(), "a closed stream reports no bad format");
		}

		// 6. Producers, a reader and device changes at once.
		{
			const auto started = std::chrono::steady_clock::now();
			MicChain chain;
			std::atomic<bool> done{ false };
			int64_t read_blocks = 0;
			int64_t events = 0;
			int64_t order_errors = 0;
			double last_event_rate = 0;
			// The first stream's rate until its first change; each change's rate after it.
			double rate = 8000;
			auto read_all = [&] {
				MicChain::Item item;
				while (chain.next(item)) {
					if (item.is_event) {
						events += 1;
						if (item.event.sample_rate <= last_event_rate) {
							order_errors += 1; // the changes come in order
						}
						last_event_rate = item.event.sample_rate;
						rate = item.event.sample_rate;
					} else {
						read_blocks += 1;
						if (item.block.sample_rate != rate) {
							order_errors += 1; // a block of another stream than the last change's
						}
					}
				}
			};
			std::thread reader([&] {
				while (!done.load()) {
					read_all();
					std::this_thread::yield();
				}
			});
			std::vector<std::thread> producers;
			std::vector<std::shared_ptr<std::atomic<bool>>> stops;
			const int changes = 60;
			for (int k = 0; k < changes; k++) {
				const double stream_rate = 8000 + 100 * k;
				auto stream = std::make_shared<MicStream>(stream_rate, 5, 8);
				auto stop = std::make_shared<std::atomic<bool>>(false);
				// The new engine starts producing before it is chained.
				producers.emplace_back([stream, stop, stream_rate] {
					const int frames = (int)(stream_rate / 1000);
					Buffer buffer(2, frames, 0.1f, 0.0f);
					while (!stop->load()) {
						stream->push(buffer.pointers.data(), 2, frames, false);
					}
					// A few late callbacks after the engine was closed.
					for (int i = 0; i < 20; i++) {
						stream->push(buffer.pointers.data(), 2, frames, false);
					}
				});
				if (k > 0) {
					chain.close_current();
					stops.back()->store(true);
					MicEvent changed;
					changed.event = "device-changed";
					changed.sample_rate = stream_rate;
					chain.add_event(changed);
				}
				chain.add_stream(stream);
				stops.push_back(stop);
				std::this_thread::sleep_for(std::chrono::milliseconds(3));
			}
			stops.back()->store(true);
			chain.close_current();
			for (std::thread &producer : producers) {
				producer.join();
			}
			done = true;
			reader.join();
			read_all(); // what is left after the last stream closed
			MicChain::Item rest;
			check(order_errors == 0, "a block or change out of order (" + std::to_string(order_errors) + ")");
			check(events == changes - 1, "the reader got " + std::to_string(events) + " of " + std::to_string(changes - 1) + " device changes");
			check(rate == 8000 + 100 * (changes - 1), "the reader reached the last stream");
			check(read_blocks > 0 && !chain.next(rest), "blocks read, and the chain is empty at the end");
			report[@"stress"] = @{
				@"blocksRead" : @(read_blocks),
				@"events" : @(events),
				@"dropped" : @(chain.dropped()),
				@"orderErrors" : @(order_errors),
				@"ms" : @(std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::steady_clock::now() - started).count()),
			};
		}

		NSMutableArray *list = [NSMutableArray array];
		for (const std::string &failure : failures) {
			[list addObject:@(failure.c_str())];
		}
		report[@"failures"] = list;
		NSData *json = [NSJSONSerialization dataWithJSONObject:report options:0 error:nil];
		printf("MIC_STREAM %s\n", [[NSString alloc] initWithData:json encoding:NSUTF8StringEncoding].UTF8String);
		return failures.empty() ? 0 : 1;
	}
}
