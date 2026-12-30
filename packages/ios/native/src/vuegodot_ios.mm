#include "vuegodot_ios.h"

#import "app_links.h"
#import "app_state.h"
#import "audio_session.h"
#import "back_gesture.h"
#import "browser_pages.h"
#import "camera_stream.h"
#import "convert.h"
#import "downloads.h"
#import "event_queue.h"
#import "file_exchange.h"
#import "haptics.h"
#import "kept_picture.h"
#import "launch_screen.h"
#import "microphone_capture.h"
#import "motion_sensors.h"
#import "network_watch.h"
#import "notifications.h"
#import "permissions.h"
#import "push_tokens.h"
#import "secure_store.h"
#import "video_player.h"
#import "window_insets.h"

#include <godot_cpp/core/class_db.hpp>

using namespace godot;
using vgi::options;
using vgi::text;
using vgi::variant;

namespace {

/** JavaScript does not see more than this many events when it did not run. */
const NSUInteger kWaitingEvents = 64;

VGIEvent *with_id(VGIEvent *event, int64_t id) {
	NSMutableDictionary *answer = [event mutableCopy];
	answer[@"id"] = @(id);
	return answer;
}

/** The one of the app, for the events that come before it exists and on any thread. Main thread only. */
VueGodotIos *singleton = nullptr;
VGIEventQueue *events = nil;
VGIAppLinks *links = nil;
VGINotifications *notifications = nil;

VGIReport reply(NSString *type) {
	return ^(VGIEvent *event) { [events addReply:type event:event]; };
}

VGIReport latest(NSString *type) {
	return ^(VGIEvent *event) { [events addLatest:type event:event]; };
}

VGIReport each(NSString *type) {
	return ^(VGIEvent *event) { [events add:type event:event]; };
}

void (^link_from(NSString *source))(NSString *) {
	return ^(NSString *url) { [events add:@"link" event:@{ @"url" : url, @"source" : source }]; };
}

/** Signals go out on Godot's thread, which is the main one. */
void on_singleton(void (^work)(VueGodotIos *)) {
	dispatch_async(dispatch_get_main_queue(), ^{
		if (singleton) {
			work(singleton);
		}
	});
}

} // namespace

struct VueGodotIos::Services {
	VGIAppState *state = nil;
	VGIBrowserPages *pages = nil;
	VGISecureStore *secrets = nil;
	dispatch_queue_t storage = nil;
	VGIWindowInsets *insets = nil;
	VGIBackGesture *back = nil;
	VGIFileExchange *files = nil;
	VGIPermissions *permissions = nil;
	VGIDownloads *downloads = nil;
	VGIPushTokens *push = nil;
	VGIAudioSession *audio = nil;
	VGIMicrophoneCapture *microphone = nil;
	VGICameraStream *camera = nil;
	NSMutableDictionary<NSNumber *, VGIVideoPlayer *> *videos = [NSMutableDictionary new];
	VGINetworkWatch *network = nil;
	VGIMotionSensors *sensors = nil;
	VGIHaptics *haptics = nil;
	VGILaunchScreen *launch = nil;

	VGIMicrophoneCapture *microphone_of(int64_t id) const { return microphone.request == id ? microphone : nil; }
	VGICameraStream *camera_of(int64_t id) const { return camera.request == id ? camera : nil; }
};

void VueGodotIos::listen_for_links() {
	events = [[VGIEventQueue alloc] initWithCapacity:kWaitingEvents wake:^{
		on_singleton(^(VueGodotIos *object) { object->emit_signal("events_pending"); });
	}];
	links = [[VGIAppLinks alloc] initWithLater:link_from(@"link")];
	notifications = [[VGINotifications alloc] initWithOpened:link_from(@"notification") pushed:each(@"push-message") pushOpened:each(@"push-opened")];
}

VueGodotIos::VueGodotIos() :
		services_(std::make_unique<Services>()) {
	singleton = this;
	Services &services = *services_;
	vgi::keep_last_picture();
	services.pages = [[VGIBrowserPages alloc] initWithReport:reply(@"browser") link:link_from(@"browser")];
	services.secrets = [VGISecureStore new];
	services.storage = dispatch_queue_create("org.vuegodot.secure-storage", DISPATCH_QUEUE_SERIAL);
	services.insets = [[VGIWindowInsets alloc] initWithReport:latest(@"insets")];
	services.back = [[VGIBackGesture alloc] initWithMoves:latest(@"back-progress") ends:each(@"back")];
	services.files = [[VGIFileExchange alloc] initWithReport:reply(@"files")];
	services.permissions = [[VGIPermissions alloc] initWithReport:reply(@"permission")];
	services.downloads = [[VGIDownloads alloc] initWithProgress:latest(@"download-progress") report:reply(@"download")];
	services.push = [[VGIPushTokens alloc] initWithReport:reply(@"push-token")];
	services.audio = [[VGIAudioSession alloc] initWithFocus:each(@"audio-focus") route:each(@"audio-route")];
	services.network = [[VGINetworkWatch alloc] initWithReport:latest(@"network")];
	services.sensors = [VGIMotionSensors new];
	services.haptics = [VGIHaptics new];
	services.launch = [VGILaunchScreen new];
	Services *raw = services_.get();
	services.state = [[VGIAppState alloc] initWithReport:each(@"app-state") background:^{
		[raw->microphone stop:@"background"];
		[raw->camera close:@"background"];
		for (VGIVideoPlayer *video in raw->videos.allValues) {
			[video pauseBySystem];
		}
	} active:^{ [raw->permissions refresh]; }];
}

VueGodotIos::~VueGodotIos() {
	singleton = nullptr;
	[services_->state stop];
	[services_->microphone stop:@"stopped"];
	[services_->camera close:@"stopped"];
	for (VGIVideoPlayer *video in services_->videos.allValues) {
		[video close];
	}
}

String VueGodotIos::get_addon_version() const {
	return VUEGODOT_IOS_VERSION;
}

Dictionary VueGodotIos::read_export() const {
	NSDictionary *info = NSBundle.mainBundle.infoDictionary;
	NSMutableArray<NSString *> *schemes = [NSMutableArray new];
	for (NSDictionary *type in info[@"CFBundleURLTypes"]) {
		for (NSString *scheme in type[@"CFBundleURLSchemes"]) {
			[schemes addObject:scheme.lowercaseString];
		}
	}
	// Godot writes an empty text for a permission that the project does not use, and iOS ends an app that asks with it.
	auto explained = [&](NSString *key) { return @([info[key] isKindOfClass:NSString.class] && [info[key] length] > 0); };
	return variant(@{ @"schemes" : [schemes componentsJoinedByString:@","], @"camera" : explained(@"NSCameraUsageDescription"), @"microphone" : explained(@"NSMicrophoneUsageDescription") });
}

Dictionary VueGodotIos::take_events() {
	// The app takes its first events when it calls installIos().
	[services_->launch pageFollows];
	return variant([events take]);
}

String VueGodotIos::take_initial_url() {
	return text([links takeInitial]);
}

void VueGodotIos::open_page(int64_t id, const String &url, const String &color, const String &scheme) {
	[services_->pages open:id url:text(url) color:text(color) scheme:text(scheme)];
}

void VueGodotIos::secure_storage(int64_t id, const String &operation, const String &store, const String &item, const String &value) {
	NSString *what = text(operation);
	NSString *where = text(store);
	NSString *name = text(item);
	NSString *content = text(value);
	VGISecureStore *secrets = services_->secrets;
	dispatch_async(services_->storage, ^{ reply(@"secure-storage")(with_id([secrets run:what store:where item:name value:content], id)); });
}

Dictionary VueGodotIos::read_insets() {
	return variant([services_->insets read]);
}

void VueGodotIos::set_system_bars(const String &style, bool navigation_bar) {
	[services_->insets setBars:text(style)];
}

void VueGodotIos::set_back_enabled(bool enabled) {
	[services_->back setEnabled:enabled];
}

/** An app on iOS does not leave by itself; the user does it with the home gesture. */
void VueGodotIos::leave_app() {}

void VueGodotIos::pick_files(int64_t id, const String &json) {
	[services_->files pick:id options:options(json)];
}

void VueGodotIos::save_file(int64_t id, const String &json) {
	[services_->files save:id options:options(json)];
}

void VueGodotIos::share(int64_t id, const String &json) {
	[services_->files share:id options:options(json)];
}

String VueGodotIos::query_permission(const String &name) {
	return text([services_->permissions query:text(name)]);
}

void VueGodotIos::request_permission(int64_t id, const String &name) {
	[services_->permissions request:id name:text(name)];
}

void VueGodotIos::open_app_settings() {
	[services_->permissions openSettings];
}

void VueGodotIos::start_microphone(int64_t id, const String &json) {
	[services_->microphone stop:@"stopped"];
	VGIReport waiting = latest(@"microphone-blocks");
	VGIMicrophoneCapture *capture = [[VGIMicrophoneCapture alloc] initWithRequest:id
			options:options(json)
			session:services_->audio
			blocks:^{ waiting(@{}); }
			signal:^(NSData *pcm, NSInteger sample_rate) {
				on_singleton(^(VueGodotIos *object) { object->emit_signal("microphone_block", variant(pcm), (int64_t)sample_rate); });
			}
			level:latest(@"microphone-level")
			report:reply(@"microphone")];
	services_->microphone = capture;
	if (services_->state.background) {
		[capture stop:@"background"];
	} else {
		[capture start];
	}
}

void VueGodotIos::stop_microphone(int64_t id) {
	[services_->microphone_of(id) stop:@"stopped"];
}

void VueGodotIos::set_microphone_outputs(int64_t id, const String &outputs) {
	services_->microphone_of(id).outputs = options(outputs);
}

Dictionary VueGodotIos::take_microphone_blocks(int64_t id) {
	return variant(@{ @"blocks" : [services_->microphone_of(id) take] ?: @[] });
}

void VueGodotIos::open_camera(int64_t id, const String &json) {
	[services_->camera close:@"stopped"];
	VGIReport waiting = latest(@"camera-frame");
	VGICameraStream *stream = [[VGICameraStream alloc] initWithRequest:id options:options(json) frame:^{ waiting(@{}); } report:reply(@"camera")];
	services_->camera = stream;
	if (services_->state.background) {
		[stream close:@"background"];
	} else {
		[stream open];
	}
}

void VueGodotIos::close_camera(int64_t id) {
	[services_->camera_of(id) close:@"stopped"];
}

Dictionary VueGodotIos::take_camera_frame(int64_t id) {
	return variant([services_->camera_of(id) take] ?: @{});
}

PackedByteArray VueGodotIos::read_camera_grey(int64_t id, int64_t width, int64_t height) {
	return variant([services_->camera_of(id) grey:width rows:height] ?: [NSData data]);
}

void VueGodotIos::take_camera_jpeg(int64_t id, int64_t reply_id, int64_t long_side, int64_t short_side, int64_t quality) {
	VGIReport answer = reply(@"camera-jpeg");
	VGICameraStream *stream = services_->camera_of(id);
	if (stream) {
		[stream jpeg:long_side shortSide:short_side quality:quality reply:^(VGIEvent *event) { answer(with_id(event, reply_id)); }];
	} else {
		answer(with_id(VGICameraStream.noJpeg, reply_id));
	}
}

void VueGodotIos::open_video(int64_t id, const String &json) {
	VGIReport waiting = latest(@"video-frame");
	VGIReport answer = reply(@"video");
	services_->videos[@(id)] = [[VGIVideoPlayer alloc] initWithOptions:options(json) frame:^{ waiting(@{}); } report:^(VGIEvent *event) { answer(with_id(event, id)); }];
}

void VueGodotIos::play_video(int64_t id) {
	[services_->videos[@(id)] play];
}

void VueGodotIos::pause_video(int64_t id) {
	[services_->videos[@(id)] pause];
}

void VueGodotIos::seek_video(int64_t id, int64_t ms) {
	[services_->videos[@(id)] seek:ms];
}

void VueGodotIos::set_video(int64_t id, int64_t volume, int64_t rate) {
	[services_->videos[@(id)] setVolume:volume rate:rate];
}

int64_t VueGodotIos::read_video_position(int64_t id) {
	return [services_->videos[@(id)] position];
}

Array VueGodotIos::read_video_buffered(int64_t id) {
	return variant([services_->videos[@(id)] buffered] ?: @[]);
}

Dictionary VueGodotIos::take_video_frame(int64_t id) {
	return variant([services_->videos[@(id)] take] ?: @{});
}

void VueGodotIos::close_video(int64_t id) {
	[services_->videos[@(id)] close];
	[services_->videos removeObjectForKey:@(id)];
}

bool VueGodotIos::request_audio_focus(int64_t id, bool voice, bool may_duck) {
	return [services_->audio requestFocus:id mayDuck:may_duck];
}

void VueGodotIos::release_audio_focus(int64_t id) {
	[services_->audio releaseFocus:id];
}

String VueGodotIos::read_audio_output() {
	return text([services_->audio output]);
}

Dictionary VueGodotIos::read_microphones() {
	return variant(@{ @"devices" : [services_->audio microphones] });
}

void VueGodotIos::watch_audio_route(bool on) {
	[services_->audio watchRoute:on];
}

String VueGodotIos::read_locales() const {
	return text([NSLocale.preferredLanguages componentsJoinedByString:@","]);
}

String VueGodotIos::read_time_zone() const {
	// The app keeps the zone of its start without this.
	[NSTimeZone resetSystemTimeZone];
	return text(NSTimeZone.systemTimeZone.name);
}

Dictionary VueGodotIos::read_network() {
	return variant([services_->network read]);
}

void VueGodotIos::watch_network(bool on) {
	[services_->network watch:on];
}

bool VueGodotIos::haptic_feedback(const String &kind) {
	return [services_->haptics play:text(kind)];
}

bool VueGodotIos::start_sensor(const String &kind, int64_t hz) {
	return [services_->sensors start:text(kind) hz:hz];
}

Dictionary VueGodotIos::read_sensor(const String &kind) {
	return variant([services_->sensors read:text(kind)]);
}

void VueGodotIos::stop_sensor(const String &kind) {
	[services_->sensors stop:text(kind)];
}

/** iOS has one channel for each app. */
void VueGodotIos::set_notification_channel(const String &json) {}

bool VueGodotIos::show_notification(const String &json) {
	if (![[services_->permissions query:@"notifications"] isEqualToString:@"granted"]) {
		return false;
	}
	[notifications show:options(json)];
	return true;
}

void VueGodotIos::cancel_notification(const String &id) {
	[notifications cancel:text(id)];
}

void VueGodotIos::request_push_token() {
	[services_->push request];
}

void VueGodotIos::start_download(int64_t id, const String &json) {
	[services_->downloads start:id options:options(json)];
}

void VueGodotIos::cancel_download(int64_t id) {
	[services_->downloads cancel:id];
}

void VueGodotIos::_bind_methods() {
	ClassDB::bind_method(D_METHOD("getAddonVersion"), &VueGodotIos::get_addon_version);
	ClassDB::bind_method(D_METHOD("readExport"), &VueGodotIos::read_export);
	ClassDB::bind_method(D_METHOD("takeEvents"), &VueGodotIos::take_events);
	ClassDB::bind_method(D_METHOD("takeInitialUrl"), &VueGodotIos::take_initial_url);
	ClassDB::bind_method(D_METHOD("openPage", "id", "url", "color", "scheme"), &VueGodotIos::open_page);
	ClassDB::bind_method(D_METHOD("secureStorage", "id", "operation", "store", "item", "value"), &VueGodotIos::secure_storage);
	ClassDB::bind_method(D_METHOD("readInsets"), &VueGodotIos::read_insets);
	ClassDB::bind_method(D_METHOD("setSystemBars", "style", "navigation_bar"), &VueGodotIos::set_system_bars);
	ClassDB::bind_method(D_METHOD("setBackEnabled", "enabled"), &VueGodotIos::set_back_enabled);
	ClassDB::bind_method(D_METHOD("leaveApp"), &VueGodotIos::leave_app);
	ClassDB::bind_method(D_METHOD("pickFiles", "id", "options"), &VueGodotIos::pick_files);
	ClassDB::bind_method(D_METHOD("saveFile", "id", "options"), &VueGodotIos::save_file);
	ClassDB::bind_method(D_METHOD("share", "id", "options"), &VueGodotIos::share);
	ClassDB::bind_method(D_METHOD("queryPermission", "name"), &VueGodotIos::query_permission);
	ClassDB::bind_method(D_METHOD("requestPermission", "id", "name"), &VueGodotIos::request_permission);
	ClassDB::bind_method(D_METHOD("openAppSettings"), &VueGodotIos::open_app_settings);
	ClassDB::bind_method(D_METHOD("startMicrophone", "id", "options"), &VueGodotIos::start_microphone);
	ClassDB::bind_method(D_METHOD("stopMicrophone", "id"), &VueGodotIos::stop_microphone);
	ClassDB::bind_method(D_METHOD("setMicrophoneOutputs", "id", "outputs"), &VueGodotIos::set_microphone_outputs);
	ClassDB::bind_method(D_METHOD("takeMicrophoneBlocks", "id"), &VueGodotIos::take_microphone_blocks);
	ClassDB::bind_method(D_METHOD("openCamera", "id", "options"), &VueGodotIos::open_camera);
	ClassDB::bind_method(D_METHOD("closeCamera", "id"), &VueGodotIos::close_camera);
	ClassDB::bind_method(D_METHOD("takeCameraFrame", "id"), &VueGodotIos::take_camera_frame);
	ClassDB::bind_method(D_METHOD("readCameraGrey", "id", "width", "height"), &VueGodotIos::read_camera_grey);
	ClassDB::bind_method(D_METHOD("takeCameraJpeg", "id", "reply", "long_side", "short_side", "quality"), &VueGodotIos::take_camera_jpeg);
	ClassDB::bind_method(D_METHOD("openVideo", "id", "options"), &VueGodotIos::open_video);
	ClassDB::bind_method(D_METHOD("playVideo", "id"), &VueGodotIos::play_video);
	ClassDB::bind_method(D_METHOD("pauseVideo", "id"), &VueGodotIos::pause_video);
	ClassDB::bind_method(D_METHOD("seekVideo", "id", "ms"), &VueGodotIos::seek_video);
	ClassDB::bind_method(D_METHOD("setVideo", "id", "volume", "rate"), &VueGodotIos::set_video);
	ClassDB::bind_method(D_METHOD("readVideoPosition", "id"), &VueGodotIos::read_video_position);
	ClassDB::bind_method(D_METHOD("readVideoBuffered", "id"), &VueGodotIos::read_video_buffered);
	ClassDB::bind_method(D_METHOD("takeVideoFrame", "id"), &VueGodotIos::take_video_frame);
	ClassDB::bind_method(D_METHOD("closeVideo", "id"), &VueGodotIos::close_video);
	ClassDB::bind_method(D_METHOD("requestAudioFocus", "id", "voice", "may_duck"), &VueGodotIos::request_audio_focus);
	ClassDB::bind_method(D_METHOD("releaseAudioFocus", "id"), &VueGodotIos::release_audio_focus);
	ClassDB::bind_method(D_METHOD("readAudioOutput"), &VueGodotIos::read_audio_output);
	ClassDB::bind_method(D_METHOD("readMicrophones"), &VueGodotIos::read_microphones);
	ClassDB::bind_method(D_METHOD("watchAudioRoute", "on"), &VueGodotIos::watch_audio_route);
	ClassDB::bind_method(D_METHOD("readLocales"), &VueGodotIos::read_locales);
	ClassDB::bind_method(D_METHOD("readTimeZone"), &VueGodotIos::read_time_zone);
	ClassDB::bind_method(D_METHOD("readNetwork"), &VueGodotIos::read_network);
	ClassDB::bind_method(D_METHOD("watchNetwork", "on"), &VueGodotIos::watch_network);
	ClassDB::bind_method(D_METHOD("hapticFeedback", "kind"), &VueGodotIos::haptic_feedback);
	ClassDB::bind_method(D_METHOD("startSensor", "kind", "hz"), &VueGodotIos::start_sensor);
	ClassDB::bind_method(D_METHOD("readSensor", "kind"), &VueGodotIos::read_sensor);
	ClassDB::bind_method(D_METHOD("stopSensor", "kind"), &VueGodotIos::stop_sensor);
	ClassDB::bind_method(D_METHOD("setNotificationChannel", "options"), &VueGodotIos::set_notification_channel);
	ClassDB::bind_method(D_METHOD("showNotification", "options"), &VueGodotIos::show_notification);
	ClassDB::bind_method(D_METHOD("cancelNotification", "id"), &VueGodotIos::cancel_notification);
	ClassDB::bind_method(D_METHOD("requestPushToken"), &VueGodotIos::request_push_token);
	ClassDB::bind_method(D_METHOD("startDownload", "id", "options"), &VueGodotIos::start_download);
	ClassDB::bind_method(D_METHOD("cancelDownload", "id"), &VueGodotIos::cancel_download);

	ADD_SIGNAL(MethodInfo("events_pending"));
	// The sound for native and GDScript objects, without JavaScript.
	ADD_SIGNAL(MethodInfo("microphone_block", PropertyInfo(Variant::PACKED_BYTE_ARRAY, "pcm16"), PropertyInfo(Variant::INT, "sample_rate")));
}
