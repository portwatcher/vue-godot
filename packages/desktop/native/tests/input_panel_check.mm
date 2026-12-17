// Checks native/src/macos/input_panel.mm on real AppKit without ordering any
// window on screen (NSApplicationActivationPolicyProhibited, config.no_order).
// Prints INPUT_PANEL {json}.
#import <AppKit/AppKit.h>
#import <objc/message.h>

#include "../src/macos/input_panel.h"

static NSMutableArray *failures;
static void check(bool ok, NSString *name) {
	if (!ok) {
		[failures addObject:name];
	}
}

int main() {
	@autoreleasepool {
		failures = [NSMutableArray array];
		[NSApplication sharedApplication];
		[NSApp setActivationPolicy:NSApplicationActivationPolicyProhibited];

		// 1. Content-to-screen coordinate conversion (top-left points -> bottom-left AppKit screen).
		const NSRect screenRect = vgd_macos::panel_screen_rect_for_content(NSMakeRect(1000, 100, 300, 520), 18, 440, 264, 34);
		check(screenRect.origin.x == 1018 && screenRect.origin.y == 146 && screenRect.size.width == 264 && screenRect.size.height == 34,
				@"screen rect conversion");

		// 2. Fallback Space-safety guard: never activate when app was already active or target has no window on active Space.
		const std::vector<int32_t> activeSpacePids = { 101, 202 };
		check(!vgd_macos::should_restore_app_on_space(101, true, activeSpacePids), @"no restore when app already active");
		check(!vgd_macos::should_restore_app_on_space(303, false, activeSpacePids), @"no restore when target lives on another Space");
		check(!vgd_macos::should_restore_app_on_space(0, false, activeSpacePids), @"no restore for invalid pid");
		check(vgd_macos::should_restore_app_on_space(202, false, activeSpacePids), @"restore allowed when inactive and target is on active Space");

		// 3. Non-activating NSPanel creation, flags, text editing, max length, Enter submit, Escape, and resign.
		NSWindow *parent = [[NSWindow alloc] initWithContentRect:NSMakeRect(500, 200, 300, 520)
													   styleMask:NSWindowStyleMaskBorderless
														 backing:NSBackingStoreBuffered
														   defer:YES];
		parent.level = NSFloatingWindowLevel;

		std::vector<std::string> changes;
		std::vector<std::string> submits;
		std::vector<std::string> ends;
		vgd_macos::InputPanelConfig cfg;
		cfg.x = 18;
		cfg.y = 440;
		cfg.width = 264;
		cfg.height = 34;
		cfg.max_length = 8;
		cfg.text = "hi";
		cfg.placeholder = "Write a reply";
		cfg.no_order = true;

		vgd_macos::InputPanelCallbacks cbs;
		cbs.on_change = [&](int64_t, const std::string &t) { changes.push_back(t); };
		cbs.on_submit = [&](int64_t, const std::string &t) { submits.push_back(t); };
		cbs.on_end = [&](int64_t, const std::string &r) { ends.push_back(r); };

		const int64_t s1 = vgd_macos::input_panel_begin(parent, cfg, cbs);
		check(s1 > 0, @"session started");
		NSPanel *panel = vgd_macos::input_panel_instance_for_test();
		check(panel != nil && [panel isKindOfClass:[NSPanel class]], @"instance is NSPanel");
		check((panel.styleMask & NSWindowStyleMaskNonactivatingPanel) != 0, @"has NSWindowStyleMaskNonactivatingPanel");
		check((panel.styleMask & NSWindowStyleMaskTitled) == 0, @"is borderless");
		check(panel.canBecomeKeyWindow, @"canBecomeKeyWindow is YES");
		check(!panel.canBecomeMainWindow, @"canBecomeMainWindow is NO");
		check(panel.floatingPanel, @"floatingPanel is YES");
		check(!panel.hidesOnDeactivate, @"hidesOnDeactivate is NO");
		check(!panel.isOpaque && !panel.hasShadow && panel.backgroundColor.alphaComponent == 0, @"transparent and no shadow");
		check((panel.collectionBehavior & NSWindowCollectionBehaviorCanJoinAllSpaces) != 0, @"joins all Spaces");
		check((panel.collectionBehavior & NSWindowCollectionBehaviorFullScreenAuxiliary) != 0, @"full-screen auxiliary");

		SEL isNonact = sel_registerName("_isNonactivatingPanel");
		SEL prevAct = sel_registerName("_preventsActivation");
		const bool nonactFlag = [panel respondsToSelector:isNonact] ? ((BOOL (*)(id, SEL))objc_msgSend)(panel, isNonact) : false;
		const bool prevFlag = [panel respondsToSelector:prevAct] ? ((BOOL (*)(id, SEL))objc_msgSend)(panel, prevAct) : false;
		check(nonactFlag, @"AppKit _isNonactivatingPanel is YES");
		check(prevFlag, @"AppKit _preventsActivation is YES");
		check(!NSApp.isActive, @"NSApp was never activated");

		// Max length enforcement + change callback + Enter submit.
		vgd_macos::input_panel_simulate_change_for_test("1234567890");
		check(changes.size() == 1 && changes[0] == "12345678", @"max_length enforced on change");
		vgd_macos::input_panel_simulate_submit_for_test();
		check(submits.size() == 1 && submits[0] == "12345678", @"Enter submits text");
		check(vgd_macos::input_panel_active_session_for_test() == 0, @"session closed after submit");
		check(ends.empty(), @"submit does not also emit on_end");

		// Escape closes with reason "escape".
		const int64_t s2 = vgd_macos::input_panel_begin(parent, cfg, cbs);
		check(s2 > s1, @"second session id increments");
		vgd_macos::input_panel_simulate_escape_for_test();
		check(ends.size() == 1 && ends[0] == "escape", @"Escape emits end(escape)");
		check(vgd_macos::input_panel_active_session_for_test() == 0, @"session closed after Escape");

		// Resign key closes with reason "resign".
		const int64_t s3 = vgd_macos::input_panel_begin(parent, cfg, cbs);
		check(s3 > s2, @"third session started");
		vgd_macos::input_panel_simulate_resign_for_test();
		check(ends.size() == 2 && ends[1] == "resign", @"resign key emits end(resign)");

		// Explicit end does not double-emit on_end.
		const int64_t s4 = vgd_macos::input_panel_begin(parent, cfg, cbs);
		check(vgd_macos::input_panel_end(s4), @"explicit end returns true");
		check(!vgd_macos::input_panel_end(s4), @"second end returns false");
		check(ends.size() == 2, @"explicit end emits no extra on_end");

		bool anyVisible = false;
		for (NSWindow *w in NSApp.windows) {
			anyVisible = anyVisible || w.isVisible;
		}
		check(!anyVisible, @"no window was shown on screen");
		vgd_macos::input_panel_shutdown();

		NSDictionary *report = @{
			@"failures" : failures,
			@"nonactivating_panel" : @(nonactFlag),
			@"prevents_activation" : @(prevFlag),
		};
		NSData *json = [NSJSONSerialization dataWithJSONObject:report options:0 error:nil];
		printf("INPUT_PANEL %s\n", [[NSString alloc] initWithData:json encoding:NSUTF8StringEncoding].UTF8String);
		return failures.count == 0 ? 0 : 1;
	}
}
