#pragma once

#include <godot_cpp/classes/object.hpp>
#include <godot_cpp/variant/array.hpp>
#include <godot_cpp/variant/dictionary.hpp>
#include <godot_cpp/variant/packed_byte_array.hpp>

#include <memory>

/**
 * The `VueGodotIos` singleton. Only @vue-godot/ios calls it, through the shared services of @vue-godot/device/mobile; its
 * methods are not a public API. They have the names of the Android add-on.
 *
 * Everything that happens on the iOS side goes through one queue of events: the signal says that something waits,
 * takeEvents() returns it in order.
 */
class VueGodotIos : public godot::Object {
	GDCLASS(VueGodotIos, godot::Object)

public:
	/** Call it while Godot loads the library. iOS gives the link and the notification that started the app soon after that, and before this object exists. */
	static void listen_for_links();

	VueGodotIos();
	~VueGodotIos() override;

	godot::String get_addon_version() const;
	/** `{ schemes, camera, microphone }` of the Info.plist: what the app was really exported with. */
	godot::Dictionary read_export() const;
	godot::Dictionary take_events();
	godot::String take_initial_url();

	void open_page(int64_t id, const godot::String &url, const godot::String &color, const godot::String &scheme);
	void secure_storage(int64_t id, const godot::String &operation, const godot::String &store, const godot::String &item, const godot::String &value);

	godot::Dictionary read_insets();
	void set_system_bars(const godot::String &style, bool navigation_bar);
	void set_back_enabled(bool enabled);
	void leave_app();

	void pick_files(int64_t id, const godot::String &options);
	void save_file(int64_t id, const godot::String &options);
	void share(int64_t id, const godot::String &options);

	godot::String query_permission(const godot::String &name);
	void request_permission(int64_t id, const godot::String &name);
	void open_app_settings();

	void start_microphone(int64_t id, const godot::String &options);
	void stop_microphone(int64_t id);
	void set_microphone_outputs(int64_t id, const godot::String &outputs);
	godot::Dictionary take_microphone_blocks(int64_t id);

	void open_camera(int64_t id, const godot::String &options);
	void close_camera(int64_t id);
	godot::Dictionary take_camera_frame(int64_t id);
	godot::PackedByteArray read_camera_grey(int64_t id, int64_t width, int64_t height);
	void take_camera_jpeg(int64_t id, int64_t reply, int64_t long_side, int64_t short_side, int64_t quality);

	void open_video(int64_t id, const godot::String &options);
	void play_video(int64_t id);
	void pause_video(int64_t id);
	void seek_video(int64_t id, int64_t ms);
	void set_video(int64_t id, int64_t volume, int64_t rate);
	int64_t read_video_position(int64_t id);
	godot::Array read_video_buffered(int64_t id);
	godot::Dictionary take_video_frame(int64_t id);
	void close_video(int64_t id);

	bool request_audio_focus(int64_t id, bool voice, bool may_duck);
	void release_audio_focus(int64_t id);
	godot::String read_audio_output();
	godot::Dictionary read_microphones();
	void watch_audio_route(bool on);

	godot::String read_locales() const;
	godot::String read_time_zone() const;
	godot::Dictionary read_network();
	void watch_network(bool on);
	bool haptic_feedback(const godot::String &kind);

	bool start_sensor(const godot::String &kind, int64_t hz);
	godot::Dictionary read_sensor(const godot::String &kind);
	void stop_sensor(const godot::String &kind);

	void set_notification_channel(const godot::String &options);
	bool show_notification(const godot::String &options);
	void cancel_notification(const godot::String &id);
	void request_push_token();
	void start_download(int64_t id, const godot::String &json);
	void cancel_download(int64_t id);

protected:
	static void _bind_methods();

private:
	struct Services;
	std::unique_ptr<Services> services_;
};
