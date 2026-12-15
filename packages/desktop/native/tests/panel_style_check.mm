// Checks native/src/macos/panel_style.mm on real AppKit with windows that are
// never ordered in (nothing appears on screen). Prints PANEL_STYLE {json}.
#import <AppKit/AppKit.h>
#include <objc/runtime.h>

#include "../src/macos/panel_style.h"

// Stands in for Godot's GodotWindow: an NSWindow subclass with its own state.
@interface StandInGodotWindow : NSWindow
@property(nonatomic) int windowID;
@end
@implementation StandInGodotWindow
@end

@interface Observer : NSObject
@end
@implementation Observer
- (void)observeValueForKeyPath:(NSString *)keyPath ofObject:(id)object change:(NSDictionary *)change context:(void *)context {}
@end

static NSMutableArray *failures;
static void check(bool ok, NSString *name) {
	if (!ok) [failures addObject:name];
}

static StandInGodotWindow *make_window(NSWindowStyleMask mask) {
	return [[StandInGodotWindow alloc] initWithContentRect:NSMakeRect(0, 0, 300, 420) styleMask:mask backing:NSBackingStoreBuffered defer:YES];
}

int main() {
	@autoreleasepool {
		failures = [NSMutableArray array];
		[NSApplication sharedApplication];
		[NSApp setActivationPolicy:NSApplicationActivationPolicyProhibited];
		// The style Godot creates every window with.
		const NSWindowStyleMask godot = NSWindowStyleMaskTitled | NSWindowStyleMaskClosable | NSWindowStyleMaskMiniaturizable | NSWindowStyleMaskResizable;
		StandInGodotWindow *window = make_window(godot);
		StandInGodotWindow *other = make_window(godot);
		window.windowID = 7;
		Class before = object_getClass(window);

		check(vgd_macos::set_nonactivating_panel_style(window, true), @"enable returns true");
		check(object_getClass(window) == before, @"class pointer unchanged");
		check(window.windowID == 7, @"window state kept");
		check((window.styleMask & NSWindowStyleMaskNonactivatingPanel) != 0, @"styleMask reports the panel bit");
		check((window.styleMask & ~NSWindowStyleMaskNonactivatingPanel) == godot, @"other bits unchanged");
		check((other.styleMask & NSWindowStyleMaskNonactivatingPanel) == 0, @"other windows of the class unchanged");

		// Titled to borderless removes the title bar view, which removes its
		// KVO observers from the window: this crashed with a swapped class.
		window.styleMask = NSWindowStyleMaskBorderless;
		check(window.styleMask == (NSWindowStyleMaskBorderless | NSWindowStyleMaskNonactivatingPanel), @"borderless keeps the panel bit");
		window.styleMask = window.styleMask | godot; // read-modify-write, title bar back
		window.styleMask = NSWindowStyleMaskBorderless;
		check(vgd_macos::set_nonactivating_panel_style(window, true), @"enable is idempotent");
		check(vgd_macos::set_nonactivating_panel_style(window, false), @"disable returns true");
		check(window.styleMask == NSWindowStyleMaskBorderless, @"the window never stored the panel bit");
		check(!vgd_macos::has_nonactivating_panel_style(window), @"flag cleared");

		// A window someone observes with KVO (its class is a KVO subclass).
		StandInGodotWindow *observed = make_window(godot);
		Observer *observer = [Observer new];
		[observed addObserver:observer forKeyPath:@"title" options:0 context:nullptr];
		check(vgd_macos::set_nonactivating_panel_style(observed, true), @"KVO window: enable");
		check((observed.styleMask & NSWindowStyleMaskNonactivatingPanel) != 0, @"KVO window: panel bit");
		observed.styleMask = NSWindowStyleMaskBorderless;
		observed.title = @"still observed";
		[observed removeObserver:observer forKeyPath:@"title"];
		check(vgd_macos::set_nonactivating_panel_style(observed, false), @"KVO window: disable");

		check(!window.isVisible && !other.isVisible && !observed.isVisible, @"nothing was ordered in");
		NSData *json = [NSJSONSerialization dataWithJSONObject:@{ @"failures" : failures } options:0 error:nil];
		printf("PANEL_STYLE %s\n", [[NSString alloc] initWithData:json encoding:NSUTF8StringEncoding].UTF8String);
		return failures.count == 0 ? 0 : 1;
	}
}
