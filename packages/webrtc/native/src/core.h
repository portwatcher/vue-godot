// C ABI of the Rust core. Keep in step with core/src/ffi.rs.
#pragma once

#include <cstddef>
#include <cstdint>

extern "C" {

struct VgwEvent {
	/// 0 for JSON, 1 for text and 2 for bytes of a data channel.
	uint32_t kind;
	uint32_t key;
	/// Stays valid until the next call with this connection.
	const uint8_t *data;
	size_t length;
};

struct VgwConnection;

VgwConnection *vgw_open();
bool vgw_command(VgwConnection *, const uint8_t *json, size_t length);
void vgw_send(VgwConnection *, uint32_t key, bool binary, const uint8_t *data, size_t length);
bool vgw_next(VgwConnection *, VgwEvent *);
void vgw_close(VgwConnection *);
void vgw_shutdown();

// Pictures.

struct VgwOutput;
struct VgwScreen;

/// The largest picture, as `MAX_SIZE` in core/src/video.rs. A decoder can refuse a larger one before it takes the memory.
constexpr int64_t VGW_MAX_PIXELS = 4096 * 2304;

/// The decoder of the system.
struct VgwDecoder {
	/// Null when there is none. The decoder gives every picture to `vgw_decoded`, from any thread.
	void *(*open)(const VgwOutput *);
	/// One H.264 access unit with start codes. False when it cannot be decoded.
	bool (*decode)(void *decoder, const uint8_t *unit, size_t length, int64_t ticks);
	/// After this there are no more calls of `vgw_decoded`.
	void (*close)(void *decoder);
	void (*release)(void *image);
};

struct VgwPicture {
	void *image;
	/// Keeps the image: `vgw_let_go`.
	const void *owner;
	uint32_t width;
	uint32_t height;
};

/// Call it before the first connection.
void vgw_set_decoder(const VgwDecoder *);
/// `image` is null for a unit that gave no picture. The image then belongs to the core.
void vgw_decoded(const VgwOutput *, void *image, int64_t ticks, uint32_t width, uint32_t height);
/// The pictures that nobody has let go yet, of all screens. For tests.
size_t vgw_pictures(void);
const VgwScreen *vgw_screen_open();
void vgw_screen_close(const VgwScreen *);
/// Shows the pictures of the line `mid`.
void vgw_show(const VgwConnection *, const uint8_t *mid, size_t length, const VgwScreen *);
void vgw_screen_delay(const VgwScreen *, int32_t milliseconds);
/// The picture to show from now on. False when the old one stays.
bool vgw_screen_take(const VgwScreen *, VgwPicture *);
void vgw_let_go(const void *owner);

// Sound.

struct VgwSpeaker;

const VgwSpeaker *vgw_speaker_open();
/// Gives only silence from now on.
void vgw_speaker_close(const VgwSpeaker *);
void vgw_speaker_free(const VgwSpeaker *);
/// Plays the sound of the line `mid`.
void vgw_play(const VgwConnection *, const uint8_t *mid, size_t length, const VgwSpeaker *);
/// Whether an audio thread asks for the samples.
void vgw_speaker_run(const VgwSpeaker *, bool running);
/// The time from `vgw_speaker_pull` to the ear in seconds, and the shortest wait in the buffer.
void vgw_speaker_delay(const VgwSpeaker *, double latency, int32_t milliseconds);
/// Fills in the next samples at 48 kHz, left and right.
void vgw_speaker_pull(const VgwSpeaker *, float *frames, size_t count);
/// The picture then waits for the sound that belongs to it, and the sound for the picture. Null for no sound.
void vgw_screen_follow(const VgwScreen *, const VgwSpeaker *);
/// Sends mono samples of a microphone, 16 bits each, on the line `mid`.
void vgw_speak(const VgwConnection *, const uint8_t *mid, size_t length, const uint8_t *samples, size_t count, uint32_t rate);
}
