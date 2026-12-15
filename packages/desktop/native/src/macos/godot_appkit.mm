// AppKit helpers around Godot's own macOS classes (see godot_appkit.h).
// Plain AppKit (no Godot types), so a standalone program can check them.
#import "godot_appkit.h"

#include <objc/message.h>
#include <objc/runtime.h>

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

} // namespace vgd_macos
