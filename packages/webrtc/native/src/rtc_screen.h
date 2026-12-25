#pragma once

#include "rtc_speaker.h"
#include "video_decoder.h"

#include <godot_cpp/classes/image.hpp>
#include <godot_cpp/classes/image_texture.hpp>
#include <godot_cpp/classes/ref_counted.hpp>
#include <godot_cpp/classes/texture2drd.hpp>

#include <vector>

/// The textures on the memory of the decoder. Only the render thread works with them, and it can still have work when
/// the `RtcScreen` is gone.
class RtcFrames : public godot::RefCounted {
	GDCLASS(RtcFrames, godot::RefCounted)

	struct Frame {
		godot::RID texture;
		void *metal;
		const void *owner;
	};

	ImageTextures textures;
	/// The newest frame is the last one. The graphics processor can still read the ones before.
	std::vector<Frame> frames;

	void let_go(const Frame &frame);

protected:
	static void _bind_methods() {}

public:
	godot::Ref<godot::Texture2DRD> texture;

	/// `keep` is this object, so that it lives until then.
	void present(uint64_t image, uint64_t owner, uint32_t width, uint32_t height, const godot::Ref<RtcFrames> &keep);
	void clear(const godot::Ref<RtcFrames> &keep);
	~RtcFrames() override;
};

/// The pictures of one video track as a texture, which stays the same object.
class RtcScreen : public godot::RefCounted {
	GDCLASS(RtcScreen, godot::RefCounted)

	const VgwScreen *screen = nullptr;
	/// Null when the pictures have to be copied, as for OpenGL.
	godot::Ref<RtcFrames> frames;
	godot::Ref<godot::ImageTexture> copy;
	godot::Ref<godot::Image> image;
	godot::PackedByteArray pixels;
	godot::Vector2i size;
	/// The sound that the pictures wait for, and when to ask again how long it needs to the ear.
	godot::Ref<RtcSpeaker> sound;
	uint64_t next_look = 0;

protected:
	static void _bind_methods();

public:
	RtcScreen();
	~RtcScreen() override;

	const VgwScreen *get_screen() const { return screen; }
	godot::Ref<godot::Texture2D> get_texture() const;
	/// Of the picture in the texture, or 0 before the first one.
	godot::Vector2i get_size() const { return size; }
	/// Puts the picture for now into the texture. False when the old one stays. For each frame of the app.
	/// Without `show` the picture passes and the old one stays.
	bool update(bool show);
	/// The sound of the same source, or null. Both then keep together.
	void follow(const godot::Ref<RtcSpeaker> &speaker);
	void set_delay(int64_t milliseconds);
	/// Frees the pictures and ends the decoder.
	void close();
	/// The pictures in memory, of all screens. For tests.
	static int64_t count_pictures();
};
