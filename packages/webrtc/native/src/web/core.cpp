// The core for the web. The browser has the connections, the decoders and the encryption, so there is no Rust here: this is the
// interface of core.h on top of browser.js.
//
// The app and its connections live in the main thread of the browser. Only the sound has other threads: they use a ring, and
// never call JavaScript.
#include "../core.h"
#include "../video_decoder.h"
#include "browser.h" // Written by SConstruct.

#include <emscripten.h>

#include <algorithm>
#include <atomic>
#include <cmath>
#include <deque>
#include <map>
#include <mutex>
#include <string>
#include <vector>

// Emscripten compiles these with its own functions, such as UTF8ToString and wasmMemory, around them.
// clang-format off
EM_JS(void, vgw_js_load, (const char *source), {
	if (!globalThis.vuegodotWebrtc) globalThis.vuegodotWebrtc = (0, eval)(UTF8ToString(source))(() => wasmMemory.buffer);
});
EM_JS(int, vgw_js_is_there, (), { return typeof RTCPeerConnection === 'function' && typeof AudioWorkletNode === 'function' ? 1 : 0; });
EM_JS(int, vgw_js_open, (), { return globalThis.vuegodotWebrtc.open(); });
EM_JS(int, vgw_js_command, (int id, const char *text), { return globalThis.vuegodotWebrtc.command(id, UTF8ToString(text)) ? 1 : 0; });
EM_JS(void, vgw_js_send, (int id, int key, int binary, const uint8_t *data, int length), {
	// The browser takes no memory that threads share.
	globalThis.vuegodotWebrtc.send(id, key, binary !== 0, new Uint8Array(wasmMemory.buffer, data, length).slice());
});
EM_JS(void, vgw_js_look, (int id), { globalThis.vuegodotWebrtc.look(id); });
EM_JS(int, vgw_js_first, (int id, int *numbers), {
	const event = globalThis.vuegodotWebrtc.first(id);
	if (!event) return 0;
	new Int32Array(wasmMemory.buffer, numbers, 3).set([event.kind, event.key, event.bytes.length]);
	return 1;
});
EM_JS(void, vgw_js_take, (int id, uint8_t *data), {
	new Uint8Array(wasmMemory.buffer, data).set(globalThis.vuegodotWebrtc.take(id).bytes);
});
EM_JS(void, vgw_js_close, (int id), { globalThis.vuegodotWebrtc.close(id); });
EM_JS(int, vgw_js_open_screen, (), { return globalThis.vuegodotWebrtc.openScreen(); });
EM_JS(void, vgw_js_show, (int id, const char *mid, int screen), { globalThis.vuegodotWebrtc.show(id, UTF8ToString(mid), screen); });
EM_JS(void, vgw_js_delay_screen, (int screen, int delay), { globalThis.vuegodotWebrtc.delayScreen(screen, delay); });
EM_JS(double, vgw_js_look_at_screen, (int screen), { return globalThis.vuegodotWebrtc.lookAtScreen(screen); });
EM_JS(double, vgw_js_age, (int screen), { return globalThis.vuegodotWebrtc.ageOf(screen); });
EM_JS(void, vgw_js_copy, (int screen, uint8_t *data, int width, int height, void *state), {
	globalThis.vuegodotWebrtc.copy(screen, data, width, height, state);
});
EM_JS(void, vgw_js_close_screen, (int screen), { globalThis.vuegodotWebrtc.closeScreen(screen); });
EM_JS(int, vgw_js_open_speaker, (void *ring, int size, void *rate), {
	return globalThis.vuegodotWebrtc.openSpeaker(ring, size, (value) => Atomics.store(new Int32Array(wasmMemory.buffer, rate, 1), 0, value));
});
EM_JS(void, vgw_js_play, (int id, const char *mid, int speaker), { globalThis.vuegodotWebrtc.play(id, UTF8ToString(mid), speaker); });
EM_JS(void, vgw_js_delay_speaker, (int speaker, int delay), { globalThis.vuegodotWebrtc.delaySpeaker(speaker, delay); });
EM_JS(void, vgw_js_close_speaker, (int speaker), { globalThis.vuegodotWebrtc.closeSpeaker(speaker); });
EM_JS(void, vgw_js_open_mouth, (int id, const char *mid, void *ring, int size), {
	globalThis.vuegodotWebrtc.openMouth(id, UTF8ToString(mid), ring, size);
});
// clang-format on

namespace {

constexpr uint32_t RATE = 48000;
/// In frames, a power of 2: a third of a second.
constexpr uint32_t RING_SIZE = 1 << 14;
/// What the sound waits here, on top of the wait in the browser: 40 ms.
constexpr int32_t WAIT = RATE / 25;
/// In milliseconds: a browser gives the sound of a track so much earlier than the picture that belongs to it. Measured in
/// Chrome.
constexpr double PICTURE_IS_LATE = 28;
/// More pictures than this wait for nobody.
constexpr size_t MAX_WAITING = 12;

/// One thread writes and another one reads, and one of the two is a worklet of the browser.
struct Ring {
	std::atomic<int32_t> written = 0;
	std::atomic<int32_t> read = 0;
	/// Set here. The browser answers with `is_free`, and does not touch the memory after that.
	std::atomic<int32_t> is_done = 0;
	std::atomic<int32_t> is_free = 0;
	float values[RING_SIZE * 2] = {};
};
static_assert(sizeof(Ring) == 16 + RING_SIZE * 2 * sizeof(float));

/// The browser may still use these. Only the main thread works with the list.
std::vector<Ring *> old_rings;

void let_go(Ring *ring) {
	if (ring) {
		ring->is_done = 1;
		old_rings.push_back(ring);
	}
	for (size_t index = 0; index < old_rings.size();) {
		if (old_rings[index]->is_free) {
			delete old_rings[index];
			old_rings.erase(old_rings.begin() + int64_t(index));
		} else {
			index++;
		}
	}
}

struct Picture {
	Pixels *pixels = nullptr;
	uint32_t width = 0, height = 0;
	double due = 0;
	/// The browser sets it when it has written the pixels: 1, or 2 without a picture.
	std::atomic<int32_t> state = 0;

	~Picture() { free_pixels(pixels); }
};
size_t picture_count = 0;
std::vector<Picture *> old_pictures;

void let_go(Picture *picture) {
	if (picture) {
		old_pictures.push_back(picture);
	}
	for (size_t index = 0; index < old_pictures.size();) {
		if (old_pictures[index]->state != 0) {
			delete old_pictures[index];
			picture_count--;
			old_pictures.erase(old_pictures.begin() + int64_t(index));
		} else {
			index++;
		}
	}
}

/// A microphone gives blocks from its own thread, with its own rate.
struct Mouth {
	Ring *ring = nullptr;
	double position = 0;
	float before = 0;

	void speak(const int16_t *samples, size_t count, uint32_t rate) {
		const double step = double(rate) / RATE;
		int32_t place = ring->written;
		// Between two samples of the microphone. `position` counts from the last one of the block before.
		for (; position < double(count); position += step) {
			const size_t index = size_t(position);
			const float from = index == 0 ? before : samples[index - 1] / 32768.0f;
			const float to = samples[index] / 32768.0f;
			ring->values[(uint32_t(place) & (RING_SIZE - 1)) * 2] = from + (to - from) * float(position - double(index));
			place = int32_t(uint32_t(place) + 1);
		}
		position -= double(count);
		if (count > 0) {
			before = samples[count - 1] / 32768.0f;
		}
		ring->written = place;
	}
};

double now() {
	return emscripten_get_now();
}

} // namespace

struct VgwConnection {
	int id;
	std::vector<uint8_t> data;
	/// For the threads of the microphones.
	std::mutex mutex;
	std::map<std::string, Mouth> mouths;
	/// The lines that a microphone has begun to speak on. The main thread opens them in the browser.
	std::vector<std::string> fresh;
};

struct VgwSpeaker {
	Ring *ring = new Ring;
	int id = 0;
	std::atomic<int32_t> rate = RATE;
	std::atomic<bool> is_running = false;
	std::atomic<bool> is_closed = false;
	std::atomic<double> latency = 0;
	/// Only for the thread of the sound.
	bool is_playing = false;
	double position = 0;

	/// In milliseconds, from the browser to the ear.
	double delay() const {
		if (!is_running || is_closed) {
			return 0;
		}
		const int32_t waiting = int32_t(uint32_t(ring->written) - uint32_t(ring->read));
		return (waiting > 0 && waiting < int32_t(RING_SIZE) ? waiting * 1000.0 / rate : 0) + latency * 1000;
	}

	void pull(float *frames, size_t count) {
		const double step = double(rate) / RATE;
		const int32_t needed = int32_t(std::ceil(double(count) * step + position)) + 1;
		const int32_t wait = int32_t(WAIT * step);
		const int32_t written = ring->written;
		int32_t read = ring->read;
		int32_t waiting = int32_t(uint32_t(written) - uint32_t(read));
		// The browser and Godot can have clocks that differ, and after a pause there is old sound.
		if (waiting < 0 || waiting > needed + wait * 3) {
			waiting = needed + wait;
			read = int32_t(uint32_t(written) - uint32_t(waiting));
		}
		if (is_closed || waiting < needed || (!is_playing && waiting < needed + wait)) {
			is_playing = false;
			std::fill_n(frames, count * 2, 0.0f);
			return;
		}
		is_playing = true;
		for (size_t frame = 0; frame < count; frame++, position += step) {
			const uint32_t whole = uint32_t(position);
			const float part = float(position - whole);
			const uint32_t a = (uint32_t(read) + whole) & (RING_SIZE - 1), b = (a + 1) & (RING_SIZE - 1);
			for (uint32_t side = 0; side < 2; side++) {
				const float from = ring->values[a * 2 + side];
				frames[frame * 2 + side] = from + (ring->values[b * 2 + side] - from) * part;
			}
		}
		const uint32_t whole = uint32_t(position);
		position -= whole;
		ring->read = int32_t(uint32_t(read) + whole);
	}
};

struct VgwScreen {
	int id = 0;
	/// The oldest one is the first.
	std::deque<Picture *> pictures;
	const VgwSpeaker *sound = nullptr;
};

namespace {
/// A screen can follow a speaker that goes away first.
std::vector<VgwScreen *> screens;

std::string to_string(const uint8_t *text, size_t length) {
	return std::string(reinterpret_cast<const char *>(text), length);
}
} // namespace

bool has_browser_connections() {
	if (!vgw_js_is_there()) {
		return false;
	}
	vgw_js_load(BROWSER_JS);
	return true;
}

VgwConnection *vgw_open() {
	auto *connection = new VgwConnection;
	connection->id = vgw_js_open();
	return connection;
}

bool vgw_command(VgwConnection *connection, const uint8_t *json, size_t length) {
	return vgw_js_command(connection->id, to_string(json, length).c_str());
}

void vgw_send(VgwConnection *connection, uint32_t key, bool binary, const uint8_t *data, size_t length) {
	vgw_js_send(connection->id, int(key), binary, data, int(length));
}

bool vgw_next(VgwConnection *connection, VgwEvent *event) {
	int numbers[3];
	if (!vgw_js_first(connection->id, numbers)) {
		// This is the end of the events of a frame.
		{
			const std::lock_guard lock(connection->mutex);
			for (const std::string &mid : connection->fresh) {
				vgw_js_open_mouth(connection->id, mid.c_str(), connection->mouths[mid].ring, RING_SIZE);
			}
			connection->fresh.clear();
		}
		vgw_js_look(connection->id);
		if (!vgw_js_first(connection->id, numbers)) {
			return false;
		}
	}
	connection->data.resize(size_t(numbers[2]) + 1);
	vgw_js_take(connection->id, connection->data.data());
	*event = { uint32_t(numbers[0]), uint32_t(numbers[1]), connection->data.data(), size_t(numbers[2]) };
	return true;
}

void vgw_close(VgwConnection *connection) {
	vgw_js_close(connection->id);
	for (const std::string &mid : connection->fresh) {
		// The browser does not know it.
		connection->mouths[mid].ring->is_free = 1;
	}
	for (auto &[mid, mouth] : connection->mouths) {
		let_go(mouth.ring);
	}
	delete connection;
}

void vgw_shutdown() {}

void vgw_set_decoder(const VgwDecoder *) {}

size_t vgw_pictures() {
	let_go(static_cast<Picture *>(nullptr));
	return picture_count;
}

const VgwScreen *vgw_screen_open() {
	auto *screen = new VgwScreen;
	screen->id = vgw_js_open_screen();
	screens.push_back(screen);
	return screen;
}

void vgw_screen_close(const VgwScreen *closed) {
	auto *screen = const_cast<VgwScreen *>(closed);
	vgw_js_close_screen(screen->id);
	for (Picture *picture : screen->pictures) {
		let_go(picture);
	}
	screens.erase(std::find(screens.begin(), screens.end(), screen));
	delete screen;
}

void vgw_show(const VgwConnection *connection, const uint8_t *mid, size_t length, const VgwScreen *screen) {
	vgw_js_show(connection->id, to_string(mid, length).c_str(), screen->id);
}

void vgw_screen_delay(const VgwScreen *screen, int32_t milliseconds) {
	vgw_js_delay_screen(screen->id, milliseconds);
}

bool vgw_screen_take(const VgwScreen *taken, VgwPicture *result) {
	auto *screen = const_cast<VgwScreen *>(taken);
	auto &pictures = screen->pictures;
	const double size = vgw_js_look_at_screen(screen->id);
	if (size > 0 && pictures.size() < MAX_WAITING) {
		const uint32_t width = uint32_t(size / 65536), height = uint32_t(size) & 0xffff;
		if (int64_t(width) * height <= VGW_MAX_PIXELS) {
			auto *picture = new Picture;
			uint8_t *data = nullptr;
			picture->pixels = new_pixels(size_t(width) * height * 4, data);
			picture->width = width;
			picture->height = height;
			// The browser gives the picture and its sound at the same time, but the sound still has its way through Godot.
			picture->due = now() - vgw_js_age(screen->id) + (screen->sound ? std::max(0.0, screen->sound->delay() - PICTURE_IS_LATE) : 0);
			picture_count++;
			pictures.push_back(picture);
			vgw_js_copy(screen->id, data, int(width), int(height), &picture->state);
		}
	}
	Picture *chosen = nullptr;
	while (!pictures.empty()) {
		Picture *next = pictures.front();
		const int32_t state = next->state;
		if (state == 0 || (state == 1 && next->due > now())) {
			break;
		}
		pictures.pop_front();
		if (state == 1) {
			std::swap(chosen, next);
		}
		if (next) {
			let_go(next);
		}
	}
	if (!chosen) {
		return false;
	}
	*result = { chosen->pixels, chosen, chosen->width, chosen->height };
	return true;
}

void vgw_let_go(const void *owner) {
	let_go(static_cast<Picture *>(const_cast<void *>(owner)));
}

const VgwSpeaker *vgw_speaker_open() {
	auto *speaker = new VgwSpeaker;
	speaker->id = vgw_js_open_speaker(speaker->ring, RING_SIZE, &speaker->rate);
	return speaker;
}

void vgw_speaker_close(const VgwSpeaker *closed) {
	auto *speaker = const_cast<VgwSpeaker *>(closed);
	if (!speaker->is_closed.exchange(true)) {
		vgw_js_close_speaker(speaker->id);
	}
}

void vgw_speaker_free(const VgwSpeaker *speaker) {
	vgw_speaker_close(speaker);
	for (VgwScreen *screen : screens) {
		if (screen->sound == speaker) {
			screen->sound = nullptr;
		}
	}
	let_go(speaker->ring);
	delete speaker;
}

void vgw_play(const VgwConnection *connection, const uint8_t *mid, size_t length, const VgwSpeaker *speaker) {
	if (!speaker->is_closed) {
		vgw_js_play(connection->id, to_string(mid, length).c_str(), speaker->id);
	}
}

void vgw_speaker_run(const VgwSpeaker *speaker, bool running) {
	const_cast<VgwSpeaker *>(speaker)->is_running = running;
}

void vgw_speaker_delay(const VgwSpeaker *speaker, double latency, int32_t milliseconds) {
	const_cast<VgwSpeaker *>(speaker)->latency = latency;
	vgw_js_delay_speaker(speaker->id, milliseconds);
}

void vgw_speaker_pull(const VgwSpeaker *speaker, float *frames, size_t count) {
	const_cast<VgwSpeaker *>(speaker)->pull(frames, count);
}

void vgw_screen_follow(const VgwScreen *screen, const VgwSpeaker *speaker) {
	const_cast<VgwScreen *>(screen)->sound = speaker;
}

void vgw_speak(const VgwConnection *spoken, const uint8_t *mid, size_t length, const uint8_t *samples, size_t count, uint32_t rate) {
	auto *connection = const_cast<VgwConnection *>(spoken);
	const std::string name = to_string(mid, length);
	const std::lock_guard lock(connection->mutex);
	Mouth &mouth = connection->mouths[name];
	if (!mouth.ring) {
		mouth.ring = new Ring;
		connection->fresh.push_back(name);
	}
	mouth.speak(reinterpret_cast<const int16_t *>(samples), count, rate);
}

// The browser decodes, and writes RGBA itself.

const VgwDecoder *system_decoder() {
	return nullptr;
}

Pixels *ready_pixels(void *image) {
	return static_cast<Pixels *>(image);
}
