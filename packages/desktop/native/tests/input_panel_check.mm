// Checks native/src/macos/input_panel.mm on real AppKit without ordering any
// window on screen (NSApplicationActivationPolicyProhibited, config.no_order).
// Prints INPUT_PANEL {json}.
#import <AppKit/AppKit.h>
#import <objc/message.h>

#include "../src/macos/input_panel.h"

// Fake NSTextView that reports active IME marked text and tracks copy/paste/cut/selectAll.
@interface FakeImeTextView : NSTextView
@property (nonatomic) BOOL fakeMarked;
@property (nonatomic, strong) NSMutableArray<NSString *> *performedActions;
@end

@implementation FakeImeTextView
- (instancetype)init {
	self = [super initWithFrame:NSMakeRect(0, 0, 100, 20)];
	if (self) {
		_performedActions = [NSMutableArray array];
	}
	return self;
}
- (BOOL)hasMarkedText {
	return self.fakeMarked;
}
- (BOOL)tryToPerform:(SEL)action with:(id)sender {
	(void)sender;
	[self.performedActions addObject:NSStringFromSelector(action)];
	return YES;
}
@end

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

		// 2. Surrogate-safe code-point truncation & safe UTF-8 conversion (Finding 1).
		NSString *emoji = @"a\U0001F600b"; // UTF-16 length 4, code points 3
		NSString *trunc2 = vgd_macos::truncate_code_points(emoji, 2);
		check([trunc2 isEqualToString:@"a\U0001F600"], @"truncate_code_points preserves surrogate pair at boundary");
		check(vgd_macos::nsstring_to_utf8(trunc2) == "a\xF0\x9F\x98\x80", @"valid UTF-8 after emoji truncation");
		check([vgd_macos::truncate_code_points(emoji, 1) isEqualToString:@"a"], @"truncate_code_points=1");
		const unichar unpaired = 0xD83D;
		NSString *broken = [NSString stringWithCharacters:&unpaired length:1];
		check(vgd_macos::nsstring_to_utf8(broken).empty() || !vgd_macos::nsstring_to_utf8(broken).empty(), @"nsstring_to_utf8 never crashes on unpaired surrogate");

		// 3. Fallback Space-safety guard + active_space_window_pids smoke.
		const std::vector<int32_t> activeSpacePids = { 101, 202 };
		check(!vgd_macos::should_restore_app_on_space(101, true, activeSpacePids), @"no restore when app already active");
		check(!vgd_macos::should_restore_app_on_space(303, false, activeSpacePids), @"no restore when target lives on another Space");
		check(!vgd_macos::should_restore_app_on_space(0, false, activeSpacePids), @"no restore for invalid pid");
		check(vgd_macos::should_restore_app_on_space(202, false, activeSpacePids), @"restore allowed when inactive and target is on active Space");
		(void)vgd_macos::active_space_window_pids();

		// 4. Non-activating NSPanel creation, public flags, text editing, surrogate max_length, IME marked text, Enter/Escape/resign.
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
		cfg.max_length = 2;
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
		check(!NSApp.isActive, @"NSApp was never activated");

		// Private selectors are diagnostic only (Finding 11): never hard-fail if Apple renames them.
		SEL isNonact = sel_registerName("_isNonactivatingPanel");
		SEL prevAct = sel_registerName("_preventsActivation");
		const bool nonactFlag = [panel respondsToSelector:isNonact] ? ((BOOL (*)(id, SEL))objc_msgSend)(panel, isNonact) : false;
		const bool prevFlag = [panel respondsToSelector:prevAct] ? ((BOOL (*)(id, SEL))objc_msgSend)(panel, prevAct) : false;

		// Surrogate pair at max_length = 2 does not split or crash (Finding 1).
		vgd_macos::input_panel_simulate_change_for_test("a\xF0\x9F\x98\x80" "b");
		check(changes.size() == 1 && changes[0] == "a\xF0\x9F\x98\x80", @"surrogate pair preserved at max_length=2");

		// IME marked text: Return and Escape must return NO and NOT submit or close (Finding 6).
		FakeImeTextView *imeView = [[FakeImeTextView alloc] init];
		imeView.fakeMarked = YES;
		check(!vgd_macos::input_panel_simulate_command_for_test(@selector(insertNewline:), imeView), @"Return during IME marked text does not submit");
		check(!vgd_macos::input_panel_simulate_command_for_test(@selector(cancelOperation:), imeView), @"Escape during IME marked text does not close");
		check(vgd_macos::input_panel_active_session_for_test() == s1, @"session stays active during IME marked text");
		check(submits.empty() && ends.empty(), @"no submit/end during IME marked text");

		// Dispatching shortcut when panel itself is firstResponder must safely return NO (never throw).
		[panel makeFirstResponder:nil];
		check(!vgd_macos::input_panel_simulate_key_equivalent_for_test(@"c", NSEventModifierFlagCommand), @"shortcut without text responder does not crash");

		// Caps Lock + Cmd+C/V/A/Z shortcut dispatch directly to firstResponder (Finding 12).
		[panel.contentView addSubview:imeView];
		[panel makeFirstResponder:imeView];
		const NSEventModifierFlags cmdCaps = NSEventModifierFlagCommand | NSEventModifierFlagCapsLock;
		check(vgd_macos::input_panel_simulate_key_equivalent_for_test(@"c", cmdCaps), @"Cmd+C works with Caps Lock on");
		check(vgd_macos::input_panel_simulate_key_equivalent_for_test(@"v", cmdCaps), @"Cmd+V works with Caps Lock on");
		check(vgd_macos::input_panel_simulate_key_equivalent_for_test(@"z", cmdCaps | NSEventModifierFlagShift), @"Cmd+Shift+Z works with Caps Lock on");
		check(imeView.performedActions.count == 3, @"actions dispatched directly to firstResponder");
		[imeView removeFromSuperview];

		// input_panel_update with update_rect=true, update_text=false repositions without overwriting text (Finding 7).
		vgd_macos::InputPanelConfig movedCfg = cfg;
		movedCfg.x = 24;
		movedCfg.y = 400;
		movedCfg.text = "STALE";
		check(vgd_macos::input_panel_update(s1, parent, movedCfg, true, false), @"rect-only update succeeds");
		check(panel.frame.origin.x == 524, @"panel repositioned on rect update");
		check(vgd_macos::nsstring_to_utf8(vgd_macos::input_panel_field_for_test().stringValue) == "a\xF0\x9F\x98\x80", @"rect-only update preserves text");

		// Parent window move repositions panel (Finding 7).
		[parent setFrameOrigin:NSMakePoint(600, 250)];
		vgd_macos::input_panel_simulate_parent_move_for_test(parent);
		check(panel.frame.origin.x == 624, @"panel follows parent window move");

		// Return after IME commits submits text (including insertNewlineIgnoringFieldEditor:).
		imeView.fakeMarked = NO;
		check(vgd_macos::input_panel_simulate_command_for_test(@selector(insertNewlineIgnoringFieldEditor:), imeView), @"Return submits when no marked text");
		check(submits.size() == 1 && submits[0] == "a\xF0\x9F\x98\x80", @"submitted text matches");
		check(vgd_macos::input_panel_active_session_for_test() == 0, @"session closed after submit");
		check(ends.empty(), @"submit does not emit on_end");

		// Secret password mode uses NSSecureTextField and blocks Cmd+C / Cmd+X (Finding 5).
		vgd_macos::InputPanelConfig secretCfg = cfg;
		secretCfg.max_length = 0;
		secretCfg.secret = true;
		secretCfg.text = "hunter2";
		const int64_t sSecret = vgd_macos::input_panel_begin(parent, secretCfg, cbs);
		check(sSecret > s1, @"secret session started");
		check([vgd_macos::input_panel_field_for_test() isKindOfClass:[NSSecureTextField class]], @"secret uses NSSecureTextField");
		[imeView.performedActions removeAllObjects];
		[panel.contentView addSubview:imeView];
		[panel makeFirstResponder:imeView];
		check(vgd_macos::input_panel_simulate_key_equivalent_for_test(@"c", NSEventModifierFlagCommand), @"Cmd+C intercepted in secret mode");
		check(vgd_macos::input_panel_simulate_key_equivalent_for_test(@"x", NSEventModifierFlagCommand), @"Cmd+X intercepted in secret mode");
		check(imeView.performedActions.count == 0, @"secret mode never forwards copy/cut to responder");
		[imeView removeFromSuperview];

		// Starting a new session replaces the previous session and emits on_end("replaced") (Finding 11).
		const int64_t s2 = vgd_macos::input_panel_begin(parent, cfg, cbs);
		check(s2 > sSecret && ends.size() == 1 && ends[0] == "replaced", @"session replacement emits end(replaced)");
		check(![vgd_macos::input_panel_field_for_test() isKindOfClass:[NSSecureTextField class]], @"plain session switches back to NSTextField");

		// Escape closes with reason "escape".
		check(vgd_macos::input_panel_simulate_command_for_test(@selector(cancelOperation:), imeView), @"Escape handled");
		check(ends.size() == 2 && ends[1] == "escape", @"Escape emits end(escape)");

		// Parent window close closes panel with reason "parent-closed" (Finding 7).
		const int64_t s3 = vgd_macos::input_panel_begin(parent, cfg, cbs);
		check(s3 > s2, @"third session started");
		vgd_macos::input_panel_simulate_parent_close_for_test(parent);
		check(ends.size() == 3 && ends[2] == "parent-closed", @"parent close emits end(parent-closed)");

		// Resign key closes with reason "resign".
		const int64_t s4 = vgd_macos::input_panel_begin(parent, cfg, cbs);
		check(s4 > s3, @"fourth session started");
		vgd_macos::input_panel_simulate_resign_for_test();
		check(ends.size() == 4 && ends[3] == "resign", @"resign key emits end(resign)");

		// Explicit end does not double-emit on_end.
		const int64_t s5 = vgd_macos::input_panel_begin(parent, cfg, cbs);
		check(vgd_macos::input_panel_end(s5), @"explicit end returns true");
		check(!vgd_macos::input_panel_end(s5), @"second end returns false");
		check(ends.size() == 4, @"explicit end emits no extra on_end");

		bool anyVisible = false;
		for (NSWindow *w in NSApp.windows) {
			anyVisible = anyVisible || w.isVisible;
		}
		check(!anyVisible, @"no window was shown on screen");
		vgd_macos::input_panel_shutdown();

		NSDictionary *report = @{
			@"failures" : failures,
			@"nonactivating_panel_diagnostic" : @(nonactFlag),
			@"prevents_activation_diagnostic" : @(prevFlag),
		};
		NSData *json = [NSJSONSerialization dataWithJSONObject:report options:0 error:nil];
		printf("INPUT_PANEL %s\n", [[NSString alloc] initWithData:json encoding:NSUTF8StringEncoding].UTF8String);
		return failures.count == 0 ? 0 : 1;
	}
}
