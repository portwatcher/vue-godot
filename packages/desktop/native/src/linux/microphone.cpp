// Microphone capture with PulseAudio, which PipeWire also speaks: mono samples with 16 kHz, which the server converts from
// the format of the device. Everything of PulseAudio runs in its own thread; that thread only keeps plain samples, and the
// blocks for the app are made on the main thread.
//
// Linux has no permission for a microphone outside of a sandbox, and a sandbox without one shows no server. So the status is
// always "granted", as on Windows. An app that wants the consent of the user has to ask for it.
#include "support.h"

#include "../desktop_platform.h"

#include <pulse/pulseaudio.h>

#include <godot_cpp/variant/array.hpp>
#include <godot_cpp/variant/packed_vector2_array.hpp>

#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstring>
#include <deque>
#include <memory>
#include <mutex>
#include <string>
#include <vector>

using namespace godot;

namespace vgd_linux {

namespace {

constexpr uint32_t RATE = 16000;

// clang-format off
#define VGD_PULSE(X) X(pa_threaded_mainloop_new) X(pa_threaded_mainloop_free) X(pa_threaded_mainloop_start) X(pa_threaded_mainloop_stop) \
	X(pa_threaded_mainloop_get_api) X(pa_context_new) X(pa_context_unref) \
	X(pa_context_connect) X(pa_context_disconnect) X(pa_context_get_state) X(pa_context_set_state_callback) X(pa_context_get_server_info) \
	X(pa_context_get_source_info_by_name) X(pa_context_get_source_info_list) X(pa_operation_unref) X(pa_stream_new) X(pa_stream_unref) \
	X(pa_stream_connect_record) X(pa_stream_disconnect) X(pa_stream_get_state) X(pa_stream_set_state_callback) X(pa_stream_set_read_callback) \
	X(pa_stream_set_moved_callback) X(pa_stream_peek) X(pa_stream_drop) X(pa_mainloop_new) X(pa_mainloop_free) X(pa_mainloop_get_api) \
	X(pa_mainloop_prepare) X(pa_mainloop_poll) X(pa_mainloop_dispatch)
// clang-format on

struct Pulse {
#define VGD_DECLARE(name) decltype(&::name) name = nullptr;
	VGD_PULSE(VGD_DECLARE)
#undef VGD_DECLARE
	bool is_there = false;

	Pulse() {
		Library library;
		is_there = library.open("libpulse.so.0");
#define VGD_LOAD(name) is_there = is_there && library.load(name, #name);
		VGD_PULSE(VGD_LOAD)
#undef VGD_LOAD
	}
};

const Pulse &pulse() {
	static const Pulse loaded;
	return loaded;
}

Dictionary idle_state() {
	Dictionary result = success();
	result["running"] = false;
	result["starting"] = false;
	result["session"] = 0;
	result["device"] = String();
	result["sample_rate"] = 0.0;
	result["channels"] = 0;
	result["block_frames"] = 0;
	result["dropped"] = 0;
	return result;
}

struct Block {
	std::vector<int16_t> samples; // none for an event
	const char *event = nullptr;
	int64_t dropped_before = 0;
};

class Capture {
	const Pulse &pa = pulse();
	pa_threaded_mainloop *loop = nullptr;
	pa_context *context = nullptr;
	pa_stream *stream = nullptr;
	const int64_t session;
	const size_t frames;
	const size_t capacity;

	// `lock` guards the rest: both threads use it.
	mutable std::mutex lock;
	std::vector<int16_t> filling;
	std::deque<Block> items;
	std::string device;
	bool is_open = false;
	bool is_over = false;
	bool wake_pending = false;
	int64_t dropped = 0;
	int64_t dropped_before = 0;

	void wake() {
		if (!wake_pending) {
			wake_pending = true;
			emit_deferred("microphone_capture_ready", session);
		}
	}

	/** Before the first sound it is the answer to the start, and later an event. */
	void fail(const char *error) {
		std::lock_guard<std::mutex> hold(lock);
		if (is_over) {
			return;
		}
		is_over = true;
		if (is_open) {
			items.push_back({ {}, "device-lost" });
			wake();
		} else {
			emit_deferred("microphone_capture_started", session, failure(error));
		}
	}

	void on_context() {
		switch (pa.pa_context_get_state(context)) {
			case PA_CONTEXT_READY:
				if (pa_operation *operation = pa.pa_context_get_server_info(context, [](pa_context *, const pa_server_info *info, void *self) {
							static_cast<Capture *>(self)->on_server(info);
						},
							this)) {
					pa.pa_operation_unref(operation);
				}
				break;
			case PA_CONTEXT_FAILED:
			case PA_CONTEXT_TERMINATED:
				fail("no-device");
				break;
			default:
				break;
		}
	}

	void on_server(const pa_server_info *info) {
		if (info == nullptr || info->default_source_name == nullptr) {
			fail("no-device");
			return;
		}
		pa_operation *operation = pa.pa_context_get_source_info_by_name(context, info->default_source_name, [](pa_context *, const pa_source_info *info, int end, void *self) {
			static_cast<Capture *>(self)->on_source(info, end);
		},
				this);
		if (operation != nullptr) {
			pa.pa_operation_unref(operation);
		}
	}

	void on_source(const pa_source_info *info, int end) {
		if (end > 0) {
			return;
		}
		// Without a microphone the standard source is what the loudspeakers play.
		if (end < 0 || info->monitor_of_sink != PA_INVALID_INDEX) {
			fail("no-device");
			return;
		}
		{
			std::lock_guard<std::mutex> hold(lock);
			device = info->description != nullptr ? info->description : info->name;
		}
		const pa_sample_spec format = { PA_SAMPLE_S16NE, RATE, 1 };
		stream = pa.pa_stream_new(context, "Microphone", &format, nullptr);
		if (stream == nullptr) {
			fail("start-failed");
			return;
		}
		pa.pa_stream_set_state_callback(stream, [](pa_stream *, void *self) { static_cast<Capture *>(self)->on_stream(); }, this);
		pa.pa_stream_set_read_callback(stream, [](pa_stream *, size_t, void *self) { static_cast<Capture *>(self)->on_samples(); }, this);
		pa.pa_stream_set_moved_callback(stream, [](pa_stream *, void *self) { static_cast<Capture *>(self)->on_moved(); }, this);
		const uint32_t none = static_cast<uint32_t>(-1);
		const pa_buffer_attr sizes = { none, none, none, none, static_cast<uint32_t>(frames * sizeof(int16_t)) };
		// No name: the server moves the stream when the user chooses another microphone.
		if (pa.pa_stream_connect_record(stream, nullptr, &sizes, PA_STREAM_ADJUST_LATENCY) < 0) {
			fail("start-failed");
		}
	}

	void on_stream() {
		const pa_stream_state_t state = pa.pa_stream_get_state(stream);
		if (state == PA_STREAM_FAILED || state == PA_STREAM_TERMINATED) {
			fail("start-failed");
		} else if (state == PA_STREAM_READY) {
			{
				std::lock_guard<std::mutex> hold(lock);
				is_open = true;
			}
			emit_deferred("microphone_capture_started", session, this->state());
		}
	}

	void on_moved() {
		std::lock_guard<std::mutex> hold(lock);
		items.push_back({ {}, "device-changed" });
		wake();
	}

	void on_samples() {
		const void *data = nullptr;
		size_t size = 0;
		while (pa.pa_stream_peek(stream, &data, &size) == 0 && size > 0) {
			std::lock_guard<std::mutex> hold(lock);
			size_t count = size / sizeof(int16_t), at = 0;
			while (at < count) {
				const size_t part = std::min(count - at, frames - filling.size());
				// A hole in the recording has no data.
				const size_t before = filling.size();
				filling.resize(before + part, 0);
				if (data != nullptr) {
					std::memcpy(filling.data() + before, static_cast<const int16_t *>(data) + at, part * sizeof(int16_t));
				}
				at += part;
				if (filling.size() == frames) {
					push_block();
				}
			}
			pa.pa_stream_drop(stream);
		}
	}

	void push_block() {
		while (items.size() >= capacity) {
			items.pop_front();
			dropped++;
			dropped_before++;
		}
		items.push_back({ std::move(filling), nullptr, dropped_before });
		filling = {};
		filling.reserve(frames);
		dropped_before = 0;
		wake();
	}

public:
	Capture(int64_t session, size_t frames, size_t capacity) :
			session(session), frames(frames), capacity(capacity) {}

	bool open() {
		loop = pa.pa_threaded_mainloop_new();
		if (loop == nullptr) {
			return false;
		}
		context = pa.pa_context_new(pa.pa_threaded_mainloop_get_api(loop), "Vue Godot");
		if (context == nullptr) {
			return false;
		}
		pa.pa_context_set_state_callback(context, [](pa_context *, void *self) { static_cast<Capture *>(self)->on_context(); }, this);
		// It can fail at once, and then the callback has the answer already.
		pa.pa_context_connect(context, nullptr, PA_CONTEXT_NOAUTOSPAWN, nullptr);
		return pa.pa_threaded_mainloop_start(loop) == 0;
	}

	~Capture() {
		if (loop == nullptr) {
			return;
		}
		// After this no callback runs.
		pa.pa_threaded_mainloop_stop(loop);
		if (stream != nullptr) {
			pa.pa_stream_set_state_callback(stream, nullptr, nullptr);
			pa.pa_stream_disconnect(stream);
			pa.pa_stream_unref(stream);
		}
		if (context != nullptr) {
			pa.pa_context_set_state_callback(context, nullptr, nullptr);
			pa.pa_context_disconnect(context);
			pa.pa_context_unref(context);
		}
		pa.pa_threaded_mainloop_free(loop);
		if (!is_open && !is_over) {
			emit_deferred("microphone_capture_started", session, failure("stopped"));
		}
	}

	size_t queue_blocks() const { return capacity; }
	int64_t id() const { return session; }

	bool is_running() const {
		std::lock_guard<std::mutex> hold(lock);
		return !is_over;
	}

	Dictionary state() const {
		std::lock_guard<std::mutex> hold(lock);
		Dictionary result = idle_state();
		result["dropped"] = dropped;
		if (!is_over) {
			result["session"] = session;
			result["starting"] = !is_open;
		}
		if (is_open && !is_over) {
			result["running"] = true;
			result["device"] = String::utf8(device.c_str());
			result["sample_rate"] = static_cast<double>(RATE);
			result["channels"] = 1;
			result["block_frames"] = static_cast<int64_t>(frames);
		}
		return result;
	}

	Dictionary drain() {
		std::deque<Block> taken;
		Dictionary result = success();
		{
			std::lock_guard<std::mutex> hold(lock);
			taken.swap(items);
			wake_pending = false;
			result["dropped"] = dropped;
			result["running"] = !is_over;
		}
		Array list;
		for (const Block &block : taken) {
			list.push_back(to_dictionary(block));
		}
		result["items"] = list;
		result["session"] = session;
		return result;
	}

private:
	static Dictionary to_dictionary(const Block &block) {
		Dictionary item;
		if (block.event != nullptr) {
			item["kind"] = "event";
			item["event"] = block.event;
			return item;
		}
		const size_t count = block.samples.size();
		PackedVector2Array frames;
		frames.resize(static_cast<int64_t>(count));
		Vector2 *out = frames.ptrw();
		double sum = 0;
		float peak = 0;
		for (size_t i = 0; i < count; i++) {
			const float value = block.samples[i] / 32768.0f;
			out[i] = Vector2(value, value);
			sum += static_cast<double>(value) * value;
			peak = std::max(peak, std::abs(value));
		}
		item["kind"] = "block";
		item["frames"] = frames;
		item["sample_rate"] = static_cast<double>(RATE);
		item["frame_count"] = static_cast<int64_t>(count);
		item["rms"] = std::sqrt(sum / static_cast<double>(count));
		item["peak"] = peak;
		item["dropped_before"] = block.dropped_before;
		return item;
	}
};

std::unique_ptr<Capture> g_capture;
int64_t g_last_session = 0;

struct Source {
	std::string name, description;
};

/** Asks the server and waits for the answer, at most half a second. */
struct SourceList {
	const Pulse &pa = pulse();
	std::vector<Source> sources;
	std::string standard;
	int open_answers = 2;
	bool is_over = false;

	void read() {
		pa_mainloop *loop = pa.pa_mainloop_new();
		pa_context *context = loop != nullptr ? pa.pa_context_new(pa.pa_mainloop_get_api(loop), "Vue Godot") : nullptr;
		if (context != nullptr) {
			pa.pa_context_set_state_callback(context, on_context, this);
			is_over = pa.pa_context_connect(context, nullptr, PA_CONTEXT_NOAUTOSPAWN, nullptr) < 0;
			const auto end = std::chrono::steady_clock::now() + std::chrono::milliseconds(500);
			while (!is_over && open_answers > 0 && std::chrono::steady_clock::now() < end) {
				if (pa.pa_mainloop_prepare(loop, 50'000) < 0 || pa.pa_mainloop_poll(loop) < 0 || pa.pa_mainloop_dispatch(loop) < 0) {
					break;
				}
			}
			pa.pa_context_set_state_callback(context, nullptr, nullptr);
			pa.pa_context_disconnect(context);
			pa.pa_context_unref(context);
		}
		if (loop != nullptr) {
			pa.pa_mainloop_free(loop);
		}
	}

	static void on_context(pa_context *context, void *data) {
		auto *self = static_cast<SourceList *>(data);
		const pa_context_state_t state = self->pa.pa_context_get_state(context);
		self->is_over = state == PA_CONTEXT_FAILED || state == PA_CONTEXT_TERMINATED;
		if (state != PA_CONTEXT_READY) {
			return;
		}
		pa_operation *operations[] = {
			self->pa.pa_context_get_server_info(context, [](pa_context *, const pa_server_info *info, void *data) {
				auto *self = static_cast<SourceList *>(data);
				if (info != nullptr && info->default_source_name != nullptr) {
					self->standard = info->default_source_name;
				}
				self->open_answers--;
			},
					self),
			self->pa.pa_context_get_source_info_list(context, [](pa_context *, const pa_source_info *info, int end, void *data) {
				auto *self = static_cast<SourceList *>(data);
				if (end != 0) {
					self->open_answers--;
				} else if (info->monitor_of_sink == PA_INVALID_INDEX) {
					self->sources.push_back({ info->name, info->description != nullptr ? info->description : info->name });
				}
			},
					self),
		};
		for (pa_operation *operation : operations) {
			if (operation != nullptr) {
				self->pa.pa_operation_unref(operation);
			}
		}
	}
};

} // namespace

bool has_microphone_library() { return pulse().is_there; }

void microphone_shutdown() { g_capture.reset(); }

} // namespace vgd_linux

using namespace vgd_linux;

namespace vgd {

String microphone_status() { return has_microphone_library() ? "granted" : "unknown"; }

Dictionary microphone_request() {
	const String status = microphone_status();
	emit_deferred("microphone_permission_result", status);
	Dictionary result = success();
	result["status"] = status;
	result["pending"] = true;
	return result;
}

Dictionary microphone_capture_start(const Dictionary &options) {
	g_capture.reset(); // one capture at a time
	if (!has_microphone_library()) {
		return failure("unsupported");
	}
	const double block_ms = std::clamp(double(options.get("block_ms", 20.0)), 5.0, 200.0);
	const double queue_ms = std::clamp(double(options.get("max_queue_ms", 1000.0)), 2 * block_ms, 10000.0);
	auto capture = std::make_unique<Capture>(++g_last_session, static_cast<size_t>(RATE * block_ms / 1000), static_cast<size_t>(std::ceil(queue_ms / block_ms)));
	if (!capture->open()) {
		return failure("start-failed");
	}
	g_capture = std::move(capture);
	Dictionary result = success();
	result["session"] = g_last_session;
	result["pending"] = true;
	result["queue_blocks"] = static_cast<int64_t>(g_capture->queue_blocks());
	return result;
}

bool microphone_capture_stop() {
	const bool running = g_capture != nullptr && g_capture->is_running();
	g_capture.reset(); // no audio stays after a stop
	return running;
}

Dictionary microphone_capture_drain(int64_t session) {
	if (g_capture != nullptr && g_capture->id() == session) {
		return g_capture->drain();
	}
	Dictionary result = success();
	result["items"] = Array();
	result["dropped"] = 0;
	result["session"] = session;
	result["running"] = false;
	return result;
}

Dictionary microphone_capture_state() {
	return g_capture != nullptr ? g_capture->state() : idle_state();
}

Array microphone_devices() {
	Array result;
	if (!has_microphone_library()) {
		return result;
	}
	SourceList list;
	list.read();
	for (const Source &source : list.sources) {
		Dictionary entry;
		entry["id"] = String::utf8(source.name.c_str()).sha256_text();
		entry["name"] = String::utf8(source.description.c_str());
		if (source.name == list.standard) {
			result.push_front(entry);
		} else {
			result.push_back(entry);
		}
	}
	return result;
}

} // namespace vgd
