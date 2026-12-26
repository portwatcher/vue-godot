// AppKit helpers around Godot's own macOS classes (see godot_appkit.h).
// Plain AppKit (no Godot types), so a standalone program can check them.
#import "godot_appkit.h"

#include <objc/message.h>
#include <objc/runtime.h>

#include <algorithm>
#include <vector>

namespace vgd_macos {

static char kPreventsActivationKey;

bool set_prevents_activation(NSWindow *window, bool enabled) {
	SEL selector = sel_registerName("_setPreventsActivation:");
	if (window == nil || ![window respondsToSelector:selector]) {
		return false;
	}
	((void (*)(id, SEL, BOOL))objc_msgSend)(window, selector, enabled ? YES : NO);
	objc_setAssociatedObject(window, &kPreventsActivationKey, enabled ? @YES : nil, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
	return true;
}

bool prevents_activation(NSWindow *window) {
	return window != nil && objc_getAssociatedObject(window, &kPreventsActivationKey) != nil;
}

static bool (*g_skip)(void) = nullptr;
static void (*g_skipped)(void) = nullptr;

bool install_unbundled_activation_guard(bool (*skip)(void), void (*skipped)(void)) {
	Class cls = NSClassFromString(@"GodotApplication");
	SEL selector = sel_registerName("forceUnbundledWindowActivationHackStep1");
	Method method = cls != Nil ? class_getInstanceMethod(cls, selector) : nullptr;
	if (method == nullptr) {
		return false;
	}
	g_skip = skip;
	g_skipped = skipped;
	static IMP original = nullptr;
	if (original != nullptr) {
		return true; // installed before; the new callbacks apply
	}
	original = method_getImplementation(method);
	IMP saved = original;
	IMP replacement = imp_implementationWithBlock(^(id self_) {
		if (g_skip != nullptr && g_skip()) {
			if (g_skipped != nullptr) {
				g_skipped();
			}
			return;
		}
		((void (*)(id, SEL))saved)(self_, selector);
	});
	method_setImplementation(method, replacement);
	return true;
}

// ---- Hide a window with a file dialog ----

// Godot answers within a second. After this time an answer that did not come
// (a dialog that Godot did not open) changes nothing any more.
static const double kAnswerSeconds = 5;

// One for each dialog that was cancelled and that Godot did not answer yet.
struct ComingAnswer {
	__weak NSWindow *window;
	double until;
};
static std::vector<ComingAnswer> g_coming;
static bool g_showing = false; // order_front() runs
static bool g_activation_held = false;
static void (*g_activate)(id, SEL, BOOL) = nullptr;

static double now() {
	return NSProcessInfo.processInfo.systemUptime;
}

static bool answers_are_coming() {
	const double time = now();
	g_coming.erase(std::remove_if(g_coming.begin(), g_coming.end(), [time](const ComingAnswer &one) { return one.window == nil || one.until < time; }), g_coming.end());
	return !g_coming.empty();
}

static void activate_if_held() {
	if (g_activation_held) {
		g_activation_held = false;
		g_activate(NSApp, @selector(activateIgnoringOtherApps:), YES);
	}
}

// Godot activates the app first and shows the window right after it. Only the
// window tells whether both belong to a cancelled dialog.
static bool take_answer(NSWindow *window) {
	if (g_showing || !answers_are_coming()) {
		return false;
	}
	auto found = std::find_if(g_coming.begin(), g_coming.end(), [window](const ComingAnswer &one) { return one.window == window; });
	if (found == g_coming.end()) {
		return false;
	}
	g_coming.erase(found);
	g_activation_held = false;
	return true;
}

// Replaces a method for Godot's class only: AppKit's own class stays as it is.
static IMP override_method(Class cls, SEL selector, id block) {
	Method method = class_getInstanceMethod(cls, selector);
	IMP original = method_getImplementation(method);
	IMP replacement = imp_implementationWithBlock(block);
	if (!class_addMethod(cls, selector, replacement, method_getTypeEncoding(method))) {
		method_setImplementation(method, replacement);
	}
	return original;
}

static void override_show(Class cls, SEL selector) {
	__block void (*original)(id, SEL, id) = nullptr;
	original = (void (*)(id, SEL, id))override_method(cls, selector, ^(NSWindow *window, id sender) {
		if (!take_answer(window)) {
			activate_if_held();
			original(window, selector, sender);
		}
	});
}

static void install_answer_guard() {
	static bool installed = false;
	Class app = NSClassFromString(@"GodotApplication");
	Class window = NSClassFromString(@"GodotWindow");
	if (installed || app == Nil || window == Nil) {
		return;
	}
	installed = true;
	override_show(window, @selector(makeKeyAndOrderFront:));
	override_show(window, @selector(orderFront:)); // a window that takes no focus
	g_activate = (void (*)(id, SEL, BOOL))override_method(app, @selector(activateIgnoringOtherApps:), ^(id self_, BOOL ignoring) {
		if (!answers_are_coming()) {
			g_activate(self_, @selector(activateIgnoringOtherApps:), ignoring);
			return;
		}
		activate_if_held(); // no window followed the one before
		g_activation_held = true;
		dispatch_async(dispatch_get_main_queue(), ^{
			activate_if_held(); // no window followed
		});
	});
}

void order_out(NSWindow *window) {
	NSMutableArray<NSSavePanel *> *panels = [NSMutableArray array];
	for (NSWindow *sheet in window.sheets) {
		if ([sheet isKindOfClass:[NSSavePanel class]]) { // NSOpenPanel is one too
			[panels addObject:(NSSavePanel *)sheet];
		}
	}
	[window orderOut:nil];
	if (panels.count == 0) {
		return;
	}
	install_answer_guard();
	// The answer runs code of the app: not in the middle of its call.
	dispatch_async(dispatch_get_main_queue(), ^{
		for (NSSavePanel *panel in panels) {
			g_coming.push_back({ window, now() + kAnswerSeconds });
			[panel cancel:nil];
		}
	});
}

void order_front(NSWindow *window, bool make_key) {
	g_showing = true;
	if (make_key && window.canBecomeKeyWindow) {
		[window makeKeyAndOrderFront:nil];
	} else {
		[window orderFrontRegardless];
	}
	g_showing = false;
}

bool has_dialog(NSWindow *window) {
	return window.attachedSheet != nil;
}

} // namespace vgd_macos
