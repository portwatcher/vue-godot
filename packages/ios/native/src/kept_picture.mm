#import "kept_picture.h"

#import <Foundation/Foundation.h>
#import <objc/runtime.h>

#include <godot_cpp/classes/rendering_server.hpp>
#include <godot_cpp/variant/callable_method_pointer.hpp>

using namespace godot;

/** The two methods of Godot's layer that it calls with every frame, and with every new layout of the game view. */
@protocol VGIGodotLayer
- (void)stopRenderDisplayLayer;
- (void)layoutDisplayLayer;
@end

namespace {

using Method0 = void (*)(id, SEL);

Method0 show = nullptr;
Method0 make_buffers = nullptr;
/** The first frame shows the boot splash, which Godot draws without a signal. */
bool drawn = true;

void picture_drawn() {
	drawn = true;
}

void show_if_drawn(id layer, SEL command) {
	// Godot gives its rendering server a name only after the libraries.
	static const Error listens = RenderingServer::get_singleton()->connect("frame_post_draw", callable_mp_static(&picture_drawn));
	if (drawn || listens != OK) {
		drawn = false;
		show(layer, command);
	}
}

/** New buffers are empty, also when the size is the same, such as after a view over the game went away. */
void make_buffers_and_draw(id layer, SEL command) {
	make_buffers(layer, command);
	if (RenderingServer *server = RenderingServer::get_singleton()) {
		// Each change of an item makes Godot draw. This one is on no canvas.
		static const RID item = server->canvas_item_create();
		server->canvas_item_set_visible(item, true);
	}
}

Method0 replace(Class type, SEL name, Method0 with) {
	Method method = class_getInstanceMethod(type, name);
	return method ? reinterpret_cast<Method0>(method_setImplementation(method, reinterpret_cast<IMP>(with))) : nullptr;
}

} // namespace

namespace vgi {

void keep_last_picture() {
	Class layer = NSClassFromString(@"GDTOpenGLLayer");
	if (show || ![layer instancesRespondToSelector:@selector(stopRenderDisplayLayer)] || ![layer instancesRespondToSelector:@selector(layoutDisplayLayer)]) {
		return;
	}
	show = replace(layer, @selector(stopRenderDisplayLayer), show_if_drawn);
	make_buffers = replace(layer, @selector(layoutDisplayLayer), make_buffers_and_draw);
}

} // namespace vgi
