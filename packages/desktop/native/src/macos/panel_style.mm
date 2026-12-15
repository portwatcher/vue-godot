// Non-activating panel style on an NSWindow that is not an NSPanel.
// Plain AppKit (no Godot types): scripts/check-panel-style.mjs compiles this
// file on its own and checks it on windows that are never ordered in.
#import "panel_style.h"

#include <objc/runtime.h>

namespace vgd_macos {

static char kPanelStyleKey;

static bool flagged(id window) {
	return objc_getAssociatedObject(window, &kPanelStyleKey) != nil;
}

// Adds -styleMask / -setStyleMask: overrides to `cls` once. The window's class
// pointer never changes: AppKit observes windows with KVO (the title bar view
// does), and a changed class breaks the removal of those observers.
static void install_overrides(Class cls) {
	static NSMutableSet<Class> *installed = [NSMutableSet set];
	if ([installed containsObject:cls]) {
		return;
	}
	[installed addObject:cls];
	Method getter = class_getInstanceMethod(cls, @selector(styleMask));
	Method setter = class_getInstanceMethod(cls, @selector(setStyleMask:));
	typedef NSWindowStyleMask (*Getter)(id, SEL);
	typedef void (*Setter)(id, SEL, NSWindowStyleMask);
	// The implementations in effect now: inherited ones act as `super`.
	Getter original_getter = (Getter)method_getImplementation(getter);
	Setter original_setter = (Setter)method_getImplementation(setter);
	IMP new_getter = imp_implementationWithBlock(^NSWindowStyleMask(id self_) {
		NSWindowStyleMask mask = original_getter(self_, @selector(styleMask));
		return flagged(self_) ? (mask | NSWindowStyleMaskNonactivatingPanel) : mask;
	});
	IMP new_setter = imp_implementationWithBlock(^(id self_, NSWindowStyleMask mask) {
		original_setter(self_, @selector(setStyleMask:), flagged(self_) ? (mask & ~NSWindowStyleMaskNonactivatingPanel) : mask);
	});
	if (!class_addMethod(cls, @selector(styleMask), new_getter, method_getTypeEncoding(getter))) {
		method_setImplementation(getter, new_getter);
	}
	if (!class_addMethod(cls, @selector(setStyleMask:), new_setter, method_getTypeEncoding(setter))) {
		method_setImplementation(setter, new_setter);
	}
}

bool has_nonactivating_panel_style(NSWindow *window) {
	return window != nil && flagged(window);
}

bool set_nonactivating_panel_style(NSWindow *window, bool enabled) {
	if (window == nil) {
		return false;
	}
	if (enabled) {
		// -class, not object_getClass(): a KVO subclass reports its base class.
		install_overrides([window class]);
	}
	objc_setAssociatedObject(window, &kPanelStyleKey, enabled ? @YES : nil, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
	return true;
}

} // namespace vgd_macos
