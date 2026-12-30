#include "rtc_screen.h"

#include <godot_cpp/classes/image.hpp>
#include <godot_cpp/classes/rendering_device.hpp>
#include <godot_cpp/classes/rendering_server.hpp>
#include <godot_cpp/classes/time.hpp>
#include <godot_cpp/core/class_db.hpp>
#include <godot_cpp/variant/callable_method_pointer.hpp>

using namespace godot;

/// The frame on the screen and the ones that the graphics processor may still read.
static constexpr size_t KEPT_FRAMES = 4;
/// Somebody puts on other headphones during a call. In milliseconds.
static constexpr uint64_t LOOK_AGAIN = 1000;

struct Pixels {
	PackedByteArray data;
};

Pixels *new_pixels(size_t size, uint8_t *&data) {
	Pixels *pixels = memnew(Pixels);
	pixels->data.resize(int64_t(size));
	data = pixels->data.ptrw();
	return pixels;
}

void free_pixels(Pixels *pixels) {
	memdelete(pixels);
}

void RtcFrames::let_go(const Frame &frame) {
	RenderingServer *server = RenderingServer::get_singleton();
	RenderingDevice *device = server ? server->get_rendering_device() : nullptr;
	if (device && frame.texture.is_valid()) {
		device->free_rid(frame.texture);
	}
	ImageTextures::release(frame.metal);
	vgw_let_go(frame.owner);
}

void RtcFrames::present(uint64_t image, uint64_t owner, uint32_t width, uint32_t height, const Ref<RtcFrames> &) {
	RenderingDevice *device = RenderingServer::get_singleton()->get_rendering_device();
	const uint64_t metal = device->get_driver_resource(RenderingDevice::DRIVER_RESOURCE_LOGICAL_DEVICE, RID(), 0);
	const ImageTextures::Made made = textures.make(reinterpret_cast<void *>(image), metal, width, height);
	Frame frame = { RID(), made.owner, reinterpret_cast<const void *>(owner) };
	if (made.handle) {
		frame.texture = device->texture_create_from_extension(RenderingDevice::TEXTURE_TYPE_2D, RenderingDevice::DATA_FORMAT_B8G8R8A8_UNORM, RenderingDevice::TEXTURE_SAMPLES_1, RenderingDevice::TEXTURE_USAGE_SAMPLING_BIT, made.handle, width, height, 1, 1);
	}
	if (!frame.texture.is_valid()) {
		let_go(frame);
		return;
	}
	texture->set_texture_rd_rid(frame.texture);
	frames.push_back(frame);
	if (frames.size() > KEPT_FRAMES) {
		let_go(frames.front());
		frames.erase(frames.begin());
	}
}

void RtcFrames::clear(const Ref<RtcFrames> &) {
	if (texture.is_valid()) {
		texture->set_texture_rd_rid(RID());
	}
	for (const Frame &frame : frames) {
		let_go(frame);
	}
	frames.clear();
}

RtcFrames::~RtcFrames() {
	clear(Ref<RtcFrames>());
}

RtcScreen::RtcScreen() :
		screen(vgw_screen_open()) {
#ifdef WEB_ENABLED
	// A web build of Godot has no RenderingDevice to ask for.
	const bool shares = false;
#else
	RenderingServer *server = RenderingServer::get_singleton();
	const bool shares = server->get_rendering_device() && ImageTextures::fits(server->get_current_rendering_driver_name().utf8().get_data());
#endif
	if (shares) {
		frames.instantiate();
		frames->texture.instantiate();
	} else {
		copy.instantiate();
	}
}

RtcScreen::~RtcScreen() {
	close();
}

Ref<Texture2D> RtcScreen::get_texture() const {
	if (frames.is_valid()) {
		return frames->texture;
	}
	return copy;
}

bool RtcScreen::update(bool show) {
	const uint64_t now = Time::get_singleton()->get_ticks_msec();
	if (sound.is_valid() && now >= next_look) {
		next_look = now + LOOK_AGAIN;
		sound->look_at_latency();
	}
	VgwPicture picture;
	if (!screen || !vgw_screen_take(screen, &picture)) {
		return false;
	}
	if (!show) {
		vgw_let_go(picture.owner);
		return false;
	}
	const Vector2i new_size(picture.width, picture.height);
	if (frames.is_valid()) {
		size = new_size;
		const Callable present = callable_mp(frames.ptr(), &RtcFrames::present);
		RenderingServer::get_singleton()->call_on_render_thread(present.bind(reinterpret_cast<uint64_t>(picture.image), reinterpret_cast<uint64_t>(picture.owner), picture.width, picture.height, frames));
		return true;
	}
	PackedByteArray data;
	if (const Pixels *ready = ready_pixels(picture.image)) {
		data = ready->data;
	} else {
		pixels.resize(int64_t(picture.width) * picture.height * 4);
		if (copy_image(picture.image, pixels.ptrw(), picture.width, picture.height)) {
			data = pixels;
		}
	}
	vgw_let_go(picture.owner);
	if (data.is_empty()) {
		return false;
	}
	// Not kept: with a second owner of `pixels`, `ptrw()` would copy this picture before the next one.
	const Ref<Image> image = Image::create_from_data(new_size.x, new_size.y, false, Image::FORMAT_RGBA8, data);
	if (new_size != size) {
		copy->set_image(image);
	} else {
		copy->update(image);
	}
	size = new_size;
	return true;
}

void RtcScreen::follow(const Ref<RtcSpeaker> &speaker) {
	sound = speaker;
	if (screen) {
		vgw_screen_follow(screen, speaker.is_valid() ? speaker->get_speaker() : nullptr);
	}
}

void RtcScreen::set_delay(int64_t milliseconds) {
	if (screen) {
		vgw_screen_delay(screen, int32_t(milliseconds));
	}
}

void RtcScreen::close() {
	if (!screen) {
		return;
	}
	vgw_screen_close(screen);
	screen = nullptr;
	sound.unref();
	RenderingServer *server = RenderingServer::get_singleton();
	if (frames.is_valid() && server) {
		server->call_on_render_thread(callable_mp(frames.ptr(), &RtcFrames::clear).bind(frames));
	}
	pixels.clear();
}

int64_t RtcScreen::count_pictures() {
	return int64_t(vgw_pictures());
}

void RtcScreen::_bind_methods() {
	ClassDB::bind_method(D_METHOD("get_texture"), &RtcScreen::get_texture);
	ClassDB::bind_method(D_METHOD("get_size"), &RtcScreen::get_size);
	ClassDB::bind_method(D_METHOD("update", "show"), &RtcScreen::update);
	ClassDB::bind_method(D_METHOD("follow", "speaker"), &RtcScreen::follow);
	ClassDB::bind_method(D_METHOD("set_delay", "milliseconds"), &RtcScreen::set_delay);
	ClassDB::bind_method(D_METHOD("close"), &RtcScreen::close);
	ClassDB::bind_static_method("RtcScreen", D_METHOD("count_pictures"), &RtcScreen::count_pictures);
}
