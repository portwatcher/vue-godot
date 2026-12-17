// Checks native/src/macos/input_panel.mm on real AppKit without ordering any
// window on screen (NSApplicationActivationPolicyProhibited, config.no_order).
// Drives the real NSTextView field editor with setMarkedText:/insertText: and
// command selectors. Prints INPUT_PANEL {json}.
#import <AppKit/AppKit.h>
#import <objc/message.h>

#include "../src/macos/input_panel.h"

// Spy NSTextInputContext & NSTextView subclass verifying TSM sync & exact ordering (Round 3 #4, Round 4 #4).
@interface ImeContextSpy : NSTextInputContext
@property (nonatomic, weak) NSTextView *ownerView;
@property (nonatomic) int discardCalls;
@property (nonatomic) int invalidateCoordsCalls;
@property (nonatomic) NSRange selectedRangeAtDiscard;
@property (nonatomic) BOOL hasMarkedTextAtDiscard;
@property (nonatomic) NSUInteger firstInvalidateLengthAfterDiscard;
@property (nonatomic) BOOL commitSyncOnDiscard;
@end

@implementation ImeContextSpy
- (void)discardMarkedText {
	self.discardCalls += 1;
	if (self.ownerView != nil) {
		self.selectedRangeAtDiscard = self.ownerView.selectedRange;
		self.hasMarkedTextAtDiscard = [self.ownerView hasMarkedText];
		if (self.commitSyncOnDiscard && [self.ownerView hasMarkedText]) {
			// Simulate an IME that synchronously unmarks on discardMarkedText if marked text wasn't cleared first.
			[self.ownerView unmarkText];
		}
	}
	[super discardMarkedText];
}
- (void)invalidateCharacterCoordinates {
	self.invalidateCoordsCalls += 1;
	if (self.ownerView != nil && self.discardCalls > 0 && self.firstInvalidateLengthAfterDiscard == NSNotFound) {
		self.firstInvalidateLengthAfterDiscard = self.ownerView.string.length;
	}
	[super invalidateCharacterCoordinates];
}
@end

@interface ImeContextSpyTextView : NSTextView
@property (nonatomic, strong) ImeContextSpy *spyContext;
@property (nonatomic) BOOL preserveSelectionOnUnmark;
@end

@implementation ImeContextSpyTextView
- (instancetype)initWithFrame:(NSRect)frame {
	self = [super initWithFrame:frame];
	if (self) {
		_spyContext = [[ImeContextSpy alloc] initWithClient:self];
		_spyContext.ownerView = self;
		_spyContext.firstInvalidateLengthAfterDiscard = NSNotFound;
	}
	return self;
}
- (NSTextInputContext *)inputContext {
	return self.spyContext;
}
- (void)unmarkText {
	const NSRange prev = self.selectedRange;
	[super unmarkText];
	if (self.preserveSelectionOnUnmark && prev.length > 0 && NSMaxRange(prev) <= self.string.length) {
		// Simulate clause selection surviving unmarkText so caller must collapse selectedRange before discardMarkedText.
		[super setSelectedRange:prev];
	}
}
@end

// Minimal responder spy for shortcut dispatch tests.
@interface ShortcutSpyResponder : NSTextView
@property (nonatomic, strong) NSMutableArray<NSString *> *performedActions;
@end

@implementation ShortcutSpyResponder
- (instancetype)init {
	self = [super initWithFrame:NSMakeRect(0, 0, 100, 20)];
	if (self) {
		_performedActions = [NSMutableArray array];
	}
	return self;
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

		// 2. Surrogate-safe code-point truncation & safe UTF-8 conversion (Round 1 #1, Round 2 #7).
		NSString *emoji = @"a\U0001F600b"; // UTF-16 length 4, code points 3
		NSString *trunc2 = vgd_macos::truncate_code_points(emoji, 2);
		check([trunc2 isEqualToString:@"a\U0001F600"], @"truncate_code_points preserves surrogate pair at boundary");
		check(vgd_macos::nsstring_to_utf8(trunc2) == "a\xF0\x9F\x98\x80", @"valid UTF-8 after emoji truncation");
		check([vgd_macos::truncate_code_points(emoji, 1) isEqualToString:@"a"], @"truncate_code_points=1");
		const unichar unpaired = 0xD83D;
		NSString *broken = [NSString stringWithCharacters:&unpaired length:1];
		check(vgd_macos::nsstring_to_utf8(broken).empty(), @"nsstring_to_utf8 returns empty string on unpaired surrogate");

		// 3. Fallback Space-safety guard + re-entrant FallbackKeyboardSession guard (Round 2 #7).
		const std::vector<int32_t> activeSpacePids = { 101, 202 };
		check(!vgd_macos::should_restore_app_on_space(101, true, activeSpacePids), @"no restore when app already active");
		check(!vgd_macos::should_restore_app_on_space(303, false, activeSpacePids), @"no restore when target lives on another Space");
		check(!vgd_macos::should_restore_app_on_space(0, false, activeSpacePids), @"no restore for invalid pid");
		check(vgd_macos::should_restore_app_on_space(202, false, activeSpacePids), @"restore allowed when inactive and target is on active Space");
		(void)vgd_macos::active_space_window_pids();

		vgd_macos::FallbackKeyboardSession fb;
		check(fb.begin(false, 4242), @"initial fallback begin captures return pid");
		check(fb.open && !fb.was_active && fb.return_pid == 4242, @"fallback state captures inactive + return pid 4242");
		check(!fb.begin(true, 0), @"re-entrant fallback begin returns false and does not overwrite");
		check(fb.open && !fb.was_active && fb.return_pid == 4242, @"re-entrant fallback preserves original return pid 4242");
		fb.reset();
		check(!fb.open && fb.return_pid == 0 && !fb.was_active, @"fallback reset clears state");

		// 4. Parent windows: all-Spaces vs Space-bound, and hidden-parent guard (Round 2 #5).
		NSWindow *parentAllSpaces = [[NSWindow alloc] initWithContentRect:NSMakeRect(500, 200, 300, 520)
																styleMask:NSWindowStyleMaskBorderless
																  backing:NSBackingStoreBuffered
																	defer:YES];
		parentAllSpaces.level = NSFloatingWindowLevel;
		parentAllSpaces.collectionBehavior = NSWindowCollectionBehaviorCanJoinAllSpaces | NSWindowCollectionBehaviorFullScreenAuxiliary;

		NSWindow *parentSpaceBound = [[NSWindow alloc] initWithContentRect:NSMakeRect(500, 200, 300, 520)
																 styleMask:NSWindowStyleMaskBorderless
																   backing:NSBackingStoreBuffered
																	 defer:YES];
		parentSpaceBound.collectionBehavior = NSWindowCollectionBehaviorDefault;

		std::vector<std::string> changes;
		std::vector<std::string> submits;
		std::vector<std::string> ends;
		vgd_macos::InputPanelCallbacks cbs;
		cbs.on_change = [&](int64_t, const std::string &t) { changes.push_back(t); };
		cbs.on_submit = [&](int64_t, const std::string &t) { submits.push_back(t); };
		cbs.on_end = [&](int64_t, const std::string &r) { ends.push_back(r); };

		// Hidden parent must be rejected when no_order is false (Round 2 #5, Round 3 #2).
		check(vgd_macos::is_window_hidden_or_minimized(parentAllSpaces), @"hidden parent detected by is_window_hidden_or_minimized");
		vgd_macos::InputPanelConfig visibleRequiredCfg;
		visibleRequiredCfg.no_order = false;
		check(vgd_macos::input_panel_begin(parentAllSpaces, visibleRequiredCfg, cbs) == 0, @"hidden parent rejected when no_order=false");

		// Space-bound parent must NOT give panel CanJoinAllSpaces (Round 2 #5).
		vgd_macos::InputPanelConfig spaceBoundCfg;
		spaceBoundCfg.no_order = true;
		const int64_t sBound = vgd_macos::input_panel_begin(parentSpaceBound, spaceBoundCfg, cbs);
		check(sBound > 0, @"space-bound session started");
		NSPanel *panel = vgd_macos::input_panel_instance_for_test();
		check((panel.collectionBehavior & NSWindowCollectionBehaviorCanJoinAllSpaces) == 0, @"space-bound parent keeps panel Space-bound");
		check(vgd_macos::input_panel_end(sBound), @"space-bound session ended");
		check(vgd_macos::input_panel_parent_observer_count_for_test() == 0, @"parent observers removed on explicit end");

		// 5. Real field editor IME tests: marked text suppressed from on_change, Return commits,
		// Escape cancels, insertText commits with max_length, update_text preserves marked text (Round 2 #1, #2, #7).
		vgd_macos::InputPanelConfig cfg;
		cfg.x = 18;
		cfg.y = 440;
		cfg.width = 264;
		cfg.height = 34;
		cfg.padding_left = 18;
		cfg.has_padding_left = true;
		cfg.font_size = 14;
		cfg.has_font_size = true;
		cfg.max_length = 2;
		cfg.text = "";
		cfg.placeholder = "Write a reply";
		cfg.no_order = true;

		const int64_t s1 = vgd_macos::input_panel_begin(parentAllSpaces, cfg, cbs);
		check(s1 > 0, @"session started");
		check(panel != nil && [panel isKindOfClass:[NSPanel class]], @"instance is NSPanel");
		check((panel.styleMask & NSWindowStyleMaskNonactivatingPanel) != 0, @"has NSWindowStyleMaskNonactivatingPanel");
		check((panel.styleMask & NSWindowStyleMaskTitled) == 0, @"is borderless");
		check(panel.canBecomeKeyWindow, @"canBecomeKeyWindow is YES");
		check(!panel.canBecomeMainWindow, @"canBecomeMainWindow is NO");
		check(panel.floatingPanel, @"floatingPanel is YES");
		check(!panel.hidesOnDeactivate, @"hidesOnDeactivate is NO");
		check(!panel.isOpaque && !panel.hasShadow && panel.backgroundColor.alphaComponent == 0, @"transparent and no shadow");
		check((panel.collectionBehavior & NSWindowCollectionBehaviorCanJoinAllSpaces) != 0, @"all-Spaces parent mirrors CanJoinAllSpaces");
		check((panel.collectionBehavior & NSWindowCollectionBehaviorFullScreenAuxiliary) != 0, @"all-Spaces parent mirrors FullScreenAuxiliary");
		check(!NSApp.isActive, @"NSApp was never activated");
		check(vgd_macos::input_panel_parent_observer_count_for_test() > 0, @"parent observers installed while active");

		// Private selectors are diagnostic only: never hard-fail if Apple renames them.
		SEL isNonact = sel_registerName("_isNonactivatingPanel");
		SEL prevAct = sel_registerName("_preventsActivation");
		const bool nonactFlag = [panel respondsToSelector:isNonact] ? ((BOOL (*)(id, SEL))objc_msgSend)(panel, isNonact) : false;
		const bool prevFlag = [panel respondsToSelector:prevAct] ? ((BOOL (*)(id, SEL))objc_msgSend)(panel, prevAct) : false;

		// Activate the real AppKit NSTextView field editor without showing any window.
		check(vgd_macos::input_panel_activate_editor_for_test(), @"real field editor activated without ordering window");
		NSTextField *field = vgd_macos::input_panel_field_for_test();
		NSTextView *editor = (NSTextView *)[field currentEditor];
		check(editor != nil && [editor isKindOfClass:[NSTextView class]], @"currentEditor is real NSTextView");

		// Set 4-code-point CJK marked text while max_length = 2.
		[editor setMarkedText:@"にほんご" selectedRange:NSMakeRange(4, 0) replacementRange:NSMakeRange(NSNotFound, 0)];
		check([editor hasMarkedText], @"real field editor has marked text");
		vgd_macos::input_panel_notify_change_for_test();
		vgd_macos::input_panel_enforce_max_length_for_test();
		check([editor.string isEqualToString:@"にほんご"] && [editor hasMarkedText], @"marked text is not truncated by max_length during composition");
		check(changes.empty(), @"marked text is not emitted to on_change during composition");

		// update_text=true during active marked text MUST NOT overwrite marked text (Round 2 #7).
		vgd_macos::InputPanelConfig overwriteTextCfg = cfg;
		overwriteTextCfg.text = "OVERWRITE";
		check(vgd_macos::input_panel_update(s1, parentAllSpaces, overwriteTextCfg, false, true), @"update_text call returns true");
		check([editor.string isEqualToString:@"にほんご"] && [editor hasMarkedText], @"update_text preserves active marked text");

		// Return during marked text: commits marked text, obeys max_length, places caret at end, emits on_change, does NOT submit/close (Round 2 #1).
		check(vgd_macos::input_panel_simulate_command_for_test(@selector(insertNewline:), editor), @"Return during marked text handled (YES)");
		check(vgd_macos::input_panel_active_session_for_test() == s1, @"Return during marked text keeps session active");
		check(submits.empty() && ends.empty(), @"Return during marked text does not submit or end");
		check(![editor hasMarkedText], @"Return during marked text unmarks text");
		check([editor.string isEqualToString:@"にほ"], @"Return during marked text commits and enforces max_length=2");
		check(editor.selectedRange.location == 2 && editor.selectedRange.length == 0, @"caret placed at end after Return commit (not select-all)");
		check(changes.size() == 1 && changes[0] == "にほ", @"Return commit emits on_change with committed bounded text");

		// Escape during marked text: cancels marked text, leaves committed text intact, does NOT close (Round 2 #1).
		[editor setMarkedText:@"かな" selectedRange:NSMakeRange(2, 0) replacementRange:NSMakeRange(NSNotFound, 0)];
		check([editor hasMarkedText] && [editor.string isEqualToString:@"にほかな"], @"second marked text appended after committed text");
		check(vgd_macos::input_panel_simulate_command_for_test(@selector(cancelOperation:), editor), @"Escape during marked text handled (YES)");
		check(vgd_macos::input_panel_active_session_for_test() == s1, @"Escape during marked text keeps session active");
		check(ends.empty(), @"Escape during marked text does not close panel");
		check(![editor hasMarkedText], @"Escape during marked text clears marked text");
		check([editor.string isEqualToString:@"にほ"], @"Escape during marked text restores committed text");

		// insertText: commit flow enforces max_length (including emoji surrogate pair) and emits on_change (Round 2 #2).
		editor.string = @"";
		editor.selectedRange = NSMakeRange(0, 0);
		[editor setMarkedText:@"nihao" selectedRange:NSMakeRange(5, 0) replacementRange:NSMakeRange(NSNotFound, 0)];
		check(changes.size() == 1, @"setMarkedText still emits no on_change");
		[editor insertText:@"a\U0001F600b" replacementRange:NSMakeRange(NSNotFound, 0)];
		check(![editor hasMarkedText], @"insertText clears marked text");
		check(changes.size() == 2 && changes[1] == "a\xF0\x9F\x98\x80", @"insertText commits surrogate pair within max_length=2");

		// 6. input_panel_update optional font_size & padding preservation (Round 2 #4).
		vgd_macos::InputPanelConfig fontOnlyCfg;
		fontOnlyCfg.x = 24;
		fontOnlyCfg.y = 400;
		fontOnlyCfg.width = 264;
		fontOnlyCfg.height = 34;
		fontOnlyCfg.font_size = 20;
		fontOnlyCfg.has_font_size = true;
		// Notice has_padding_left is false: must preserve custom padding_left=18, NOT overwrite with default 10!
		check(vgd_macos::input_panel_update(s1, parentAllSpaces, fontOnlyCfg, true, false), @"rect + font_size update succeeds");
		check(panel.frame.origin.x == 524, @"panel repositioned on rect update");
		check(field.font != nil && fabs(field.font.pointSize - 20.0) < 0.01, @"input_panel_update updates field font_size to 20");
		NSFont *phFont = (NSFont *)[field.placeholderAttributedString attribute:NSFontAttributeName atIndex:0 effectiveRange:nil];
		check(phFont != nil && fabs(phFont.pointSize - 20.0) < 0.01, @"input_panel_update updates placeholder font_size to 20");
		check(fabs(field.frame.origin.x - 18.0) < 0.01, @"omitted padding_left preserves existing padding 18");
		check(vgd_macos::nsstring_to_utf8(field.stringValue) == "a\xF0\x9F\x98\x80", @"rect+font update preserves committed text");

		// Parent move & screen-change notifications reposition panel (Round 2 #5).
		[parentAllSpaces setFrameOrigin:NSMakePoint(600, 250)];
		vgd_macos::input_panel_simulate_parent_move_for_test(parentAllSpaces);
		check(panel.frame.origin.x == 624, @"panel follows parent window move");
		[parentAllSpaces setFrameOrigin:NSMakePoint(650, 260)];
		vgd_macos::input_panel_simulate_parent_screen_change_for_test(parentAllSpaces);
		check(panel.frame.origin.x == 674, @"panel follows parent screen change");

		// Return with no marked text submits committed text, clears fields, clears firstResponder, removes observers (Round 2 #1, #7, #8).
		check(vgd_macos::input_panel_simulate_command_for_test(@selector(insertNewlineIgnoringFieldEditor:), editor), @"Return submits when no marked text");
		check(submits.size() == 1 && submits[0] == "a\xF0\x9F\x98\x80", @"submitted text matches");
		check(vgd_macos::input_panel_active_session_for_test() == 0, @"session closed after submit");
		check(panel.firstResponder != editor, @"firstResponder cleared on submit");
		check(vgd_macos::input_panel_plain_field_for_test().stringValue.length == 0, @"plain field cleared after submit");
		check(vgd_macos::input_panel_parent_observer_count_for_test() == 0, @"parent observers removed after submit");
		check(ends.empty(), @"submit does not emit on_end");

		// 7. Resign during active marked text discards preedit, clears firstResponder, emits no on_change (Round 2 #2, #7).
		const size_t changesBeforeResign = changes.size();
		const int64_t sResign = vgd_macos::input_panel_begin(parentAllSpaces, cfg, cbs);
		check(sResign > s1 && vgd_macos::input_panel_activate_editor_for_test(), @"resign session editor activated");
		NSTextView *resignEditor = (NSTextView *)[vgd_macos::input_panel_field_for_test() currentEditor];
		[resignEditor setMarkedText:@"preedit" selectedRange:NSMakeRange(7, 0) replacementRange:NSMakeRange(NSNotFound, 0)];
		check([resignEditor hasMarkedText], @"marked text active before resign");
		vgd_macos::input_panel_simulate_resign_for_test();
		check(ends.size() == 1 && ends[0] == "resign", @"resign emits end(resign)");
		check(changes.size() == changesBeforeResign, @"resign during marked text does not emit uncommitted preedit");
		check(panel.firstResponder != resignEditor, @"resign clears firstResponder");
		check(![resignEditor hasMarkedText], @"resign discards marked text");
		check(vgd_macos::input_panel_plain_field_for_test().stringValue.length == 0, @"plain field cleared after resign");
		check(vgd_macos::input_panel_parent_observer_count_for_test() == 0, @"parent observers removed after resign");

		// 8. Secret mode uses NSSecureTextField, blocks Cmd+C/X, and wipes secret text on submit & close (Round 2 #8).
		vgd_macos::InputPanelConfig secretCfg = cfg;
		secretCfg.max_length = 0;
		secretCfg.secret = true;
		secretCfg.text = "hunter2";
		const int64_t sSecret = vgd_macos::input_panel_begin(parentAllSpaces, secretCfg, cbs);
		check(sSecret > sResign, @"secret session started");
		check([vgd_macos::input_panel_field_for_test() isKindOfClass:[NSSecureTextField class]], @"secret uses NSSecureTextField");

		// Caps Lock + shortcut tests + nil-responder safety.
		[panel makeFirstResponder:nil];
		check(!vgd_macos::input_panel_simulate_key_equivalent_for_test(@"v", NSEventModifierFlagCommand), @"shortcut without text responder does not crash");
		ShortcutSpyResponder *spy = [[ShortcutSpyResponder alloc] init];
		[panel.contentView addSubview:spy];
		[panel makeFirstResponder:spy];
		check(vgd_macos::input_panel_simulate_key_equivalent_for_test(@"c", NSEventModifierFlagCommand), @"Cmd+C intercepted in secret mode");
		check(vgd_macos::input_panel_simulate_key_equivalent_for_test(@"x", NSEventModifierFlagCommand), @"Cmd+X intercepted in secret mode");
		check(spy.performedActions.count == 0, @"secret mode never forwards copy/cut to responder");
		[spy removeFromSuperview];

		// Submit secret session -> submits "hunter2" then wipes _secureField.stringValue (Round 2 #8).
		check(vgd_macos::input_panel_simulate_command_for_test(@selector(insertNewline:), nil), @"secret submit works");
		check(submits.size() == 2 && submits[1] == "hunter2", @"secret submit emits text");
		check(vgd_macos::input_panel_secure_field_for_test().stringValue.length == 0, @"secret field wiped after submit");

		// Close secret session on Escape -> wipes _secureField.stringValue too (Round 2 #8).
		const int64_t sSecret2 = vgd_macos::input_panel_begin(parentAllSpaces, secretCfg, cbs);
		check(sSecret2 > sSecret && [vgd_macos::input_panel_secure_field_for_test().stringValue isEqualToString:@"hunter2"], @"second secret session populated");
		check(vgd_macos::input_panel_simulate_command_for_test(@selector(cancelOperation:), nil), @"Escape closes secret session");
		check(ends.size() == 2 && ends[1] == "escape", @"Escape emits end(escape)");
		check(vgd_macos::input_panel_secure_field_for_test().stringValue.length == 0, @"secret field wiped after Escape close");

		// Plain mode Caps Lock shortcuts + session replacement + parent miniaturize / app hide / parent close (Round 2 #5).
		const int64_t sPlain = vgd_macos::input_panel_begin(parentAllSpaces, cfg, cbs);
		check(sPlain > sSecret2 && ![vgd_macos::input_panel_field_for_test() isKindOfClass:[NSSecureTextField class]], @"plain session switches back to NSTextField");
		[spy.performedActions removeAllObjects];
		[panel.contentView addSubview:spy];
		[panel makeFirstResponder:spy];
		const NSEventModifierFlags cmdCaps = NSEventModifierFlagCommand | NSEventModifierFlagCapsLock;
		check(vgd_macos::input_panel_simulate_key_equivalent_for_test(@"c", cmdCaps), @"Cmd+C works with Caps Lock on");
		check(vgd_macos::input_panel_simulate_key_equivalent_for_test(@"v", cmdCaps), @"Cmd+V works with Caps Lock on");
		check(vgd_macos::input_panel_simulate_key_equivalent_for_test(@"z", cmdCaps | NSEventModifierFlagShift), @"Cmd+Shift+Z works with Caps Lock on");
		check(spy.performedActions.count == 3, @"actions dispatched directly to firstResponder");
		[spy removeFromSuperview];

		// Replace active session -> emits end("replaced").
		const int64_t sMin = vgd_macos::input_panel_begin(parentAllSpaces, cfg, cbs);
		check(sMin > sPlain && ends.size() == 3 && ends[2] == "replaced", @"session replacement emits end(replaced)");
		// Parent miniaturize closes with "parent-hidden" (Round 2 #5).
		vgd_macos::input_panel_simulate_parent_miniaturize_for_test(parentAllSpaces);
		check(ends.size() == 4 && ends[3] == "parent-hidden", @"parent miniaturize emits end(parent-hidden)");
		check(vgd_macos::input_panel_parent_observer_count_for_test() == 0, @"observers removed on miniaturize");

		// App hide closes with "parent-hidden" (Round 2 #5).
		const int64_t sHide = vgd_macos::input_panel_begin(parentAllSpaces, cfg, cbs);
		check(sHide > sMin, @"hide session started");
		vgd_macos::input_panel_simulate_app_hide_for_test();
		check(ends.size() == 5 && ends[4] == "parent-hidden", @"app hide emits end(parent-hidden)");
		check(vgd_macos::input_panel_parent_observer_count_for_test() == 0, @"observers removed on app hide");

		// Parent close closes with "parent-closed" (Round 2 #5).
		const int64_t sClose = vgd_macos::input_panel_begin(parentAllSpaces, cfg, cbs);
		check(sClose > sHide, @"close session started");
		vgd_macos::input_panel_simulate_parent_close_for_test(parentAllSpaces);
		check(ends.size() == 6 && ends[5] == "parent-closed", @"parent close emits end(parent-closed)");
		check(vgd_macos::input_panel_parent_observer_count_for_test() == 0, @"observers removed on parent close");

		// Explicit end does not double-emit on_end.
		const int64_t sEnd = vgd_macos::input_panel_begin(parentAllSpaces, cfg, cbs);
		check(vgd_macos::input_panel_end(sEnd), @"explicit end returns true");
		check(!vgd_macos::input_panel_end(sEnd), @"second end returns false");
		check(ends.size() == 6, @"explicit end emits no extra on_end");

		// 9. order_out_window parent helper closes active panel for matching parent only (Round 3 #2).
		const int64_t sOrderOut = vgd_macos::input_panel_begin(parentAllSpaces, cfg, cbs);
		check(sOrderOut > sEnd, @"order-out session started");
		check(!vgd_macos::input_panel_end_for_parent(parentSpaceBound, "parent-hidden"), @"unrelated parent does not close active panel");
		check(vgd_macos::input_panel_active_session_for_test() == sOrderOut, @"active panel stays open for unrelated parent");
		check(vgd_macos::input_panel_end_for_parent(parentAllSpaces, "parent-hidden"), @"matching parent closes active panel");
		check(ends.size() == 7 && ends[6] == "parent-hidden", @"parent order-out emits end(parent-hidden)");
		check(vgd_macos::input_panel_parent_observer_count_for_test() == 0, @"observers removed on parent order-out");

		// 10. IME Return commit syncs NSTextInputContext (max_length=0) and starts next composition cleanly (Round 3 #4).
		vgd_macos::InputPanelConfig unlimitedCfg = cfg;
		unlimitedCfg.max_length = 0;
		unlimitedCfg.text = "";
		// Verify with ImeContextSpyTextView (max_length=2) exact Round 4 #4 ordering:
		// 1) Return collapses non-empty selection BEFORE discardMarkedText, and calls invalidateCharacterCoordinates AFTER enforceMaxLength truncation.
		vgd_macos::InputPanelConfig boundedSpyCfg = cfg;
		boundedSpyCfg.max_length = 2;
		boundedSpyCfg.text = "";
		const int64_t sOrderSpy = vgd_macos::input_panel_begin(parentAllSpaces, boundedSpyCfg, cbs);
		check(sOrderSpy > sOrderOut, @"order-spy session started");
		ImeContextSpyTextView *ctxSpyView = [[ImeContextSpyTextView alloc] initWithFrame:NSMakeRect(0, 0, 200, 30)];
		ctxSpyView.preserveSelectionOnUnmark = YES;
		// Non-empty clause selection {0, 2} within 4-char marked text "にほんご".
		[ctxSpyView setMarkedText:@"にほんご" selectedRange:NSMakeRange(0, 2) replacementRange:NSMakeRange(NSNotFound, 0)];
		check([ctxSpyView hasMarkedText] && ctxSpyView.selectedRange.length == 2, @"spy view has marked text with non-empty clause selection");
		ctxSpyView.spyContext.discardCalls = 0;
		ctxSpyView.spyContext.invalidateCoordsCalls = 0;
		ctxSpyView.spyContext.selectedRangeAtDiscard = NSMakeRange(NSNotFound, 0);
		ctxSpyView.spyContext.firstInvalidateLengthAfterDiscard = NSNotFound;
		check(vgd_macos::input_panel_simulate_command_for_test(@selector(insertNewline:), ctxSpyView), @"Return commit on spy view handled");
		check(![ctxSpyView hasMarkedText] && [ctxSpyView.string isEqualToString:@"にほ"], @"Return commit truncates to max_length=2 on spy view");
		check(ctxSpyView.spyContext.discardCalls == 1, @"Return commit calls inputContext discardMarkedText");
		check(ctxSpyView.spyContext.selectedRangeAtDiscard.location == 4 && ctxSpyView.spyContext.selectedRangeAtDiscard.length == 0,
				@"Return collapses selection to endLoc BEFORE discardMarkedText");
		check(ctxSpyView.spyContext.invalidateCoordsCalls >= 1 && ctxSpyView.spyContext.firstInvalidateLengthAfterDiscard == 2,
				@"Return calls invalidateCharacterCoordinates AFTER enforceMaxLength truncation");

		// 2) Escape clears & unmarks client marked range BEFORE discardMarkedText (so a synchronous IME callback cannot commit preedit)
		// and calls invalidateCharacterCoordinates.
		ctxSpyView.preserveSelectionOnUnmark = NO;
		ctxSpyView.selectedRange = NSMakeRange(ctxSpyView.string.length, 0);
		[ctxSpyView setMarkedText:@"かな" selectedRange:NSMakeRange(2, 0) replacementRange:NSMakeRange(NSNotFound, 0)];
		ctxSpyView.spyContext.discardCalls = 0;
		ctxSpyView.spyContext.invalidateCoordsCalls = 0;
		ctxSpyView.spyContext.hasMarkedTextAtDiscard = YES;
		ctxSpyView.spyContext.firstInvalidateLengthAfterDiscard = NSNotFound;
		ctxSpyView.spyContext.commitSyncOnDiscard = YES;
		check(vgd_macos::input_panel_simulate_command_for_test(@selector(cancelOperation:), ctxSpyView), @"Escape on spy view handled");
		check(ctxSpyView.spyContext.discardCalls == 1 && !ctxSpyView.spyContext.hasMarkedTextAtDiscard,
				@"Escape clears marked range BEFORE discardMarkedText");
		check(ctxSpyView.spyContext.invalidateCoordsCalls >= 1 && ctxSpyView.spyContext.firstInvalidateLengthAfterDiscard == 2,
				@"Escape calls invalidateCharacterCoordinates after removing preedit");
		check([ctxSpyView.string isEqualToString:@"にほ"], @"Escape preserves committed text even when IME commits synchronously on discard");
		check(vgd_macos::input_panel_end(sOrderSpy), @"order-spy session ended");

		// Verify on the real NSTextView field editor (max_length=0): Return commits, then a NEXT composition commits cleanly.
		const size_t changesBeforeR3Ime = changes.size();
		const int64_t sR3Ime = vgd_macos::input_panel_begin(parentAllSpaces, unlimitedCfg, cbs);
		check(sR3Ime > sOrderSpy && vgd_macos::input_panel_activate_editor_for_test(), @"Round 3 IME session editor activated");
		NSTextView *r3Editor = (NSTextView *)[vgd_macos::input_panel_field_for_test() currentEditor];
		r3Editor.string = @"";
		r3Editor.selectedRange = NSMakeRange(0, 0);
		[r3Editor setMarkedText:@"にほんご" selectedRange:NSMakeRange(4, 0) replacementRange:NSMakeRange(NSNotFound, 0)];
		check(vgd_macos::input_panel_simulate_command_for_test(@selector(insertNewline:), r3Editor), @"Return commit on real editor (max_length=0)");
		check(![r3Editor hasMarkedText] && [r3Editor.string isEqualToString:@"にほんご"], @"real editor keeps committed text after Return+discardMarkedText");
		check(r3Editor.selectedRange.location == 4 && r3Editor.selectedRange.length == 0, @"real editor caret at end after Return commit");
		check(changes.size() == changesBeforeR3Ime + 1 && changes.back() == "にほんご", @"Return commit emits on_change");

		// Next composition on the same real field editor starts clean and appends cleanly.
		[r3Editor setMarkedText:@"せかい" selectedRange:NSMakeRange(3, 0) replacementRange:NSMakeRange(NSNotFound, 0)];
		check([r3Editor hasMarkedText] && changes.size() == changesBeforeR3Ime + 1, @"next composition suppresses on_change while marked");
		[r3Editor insertText:@"世界" replacementRange:NSMakeRange(NSNotFound, 0)];
		check(![r3Editor hasMarkedText] && [r3Editor.string isEqualToString:@"にほんご世界"], @"next composition commits cleanly after Return commit");
		check(changes.size() == changesBeforeR3Ime + 2 && changes.back() == "にほんご世界", @"next composition emits combined text");

		// 11. Escape during marked text replacing selected committed text syncs Godot field via on_change (Round 3 #5).
		vgd_macos::InputPanelConfig escCfg = unlimitedCfg;
		escCfg.text = "hello";
		const int64_t sEscSync = vgd_macos::input_panel_begin(parentAllSpaces, escCfg, cbs);
		check(sEscSync > sR3Ime && vgd_macos::input_panel_activate_editor_for_test(), @"Escape-sync session started");
		NSTextView *escEditor = (NSTextView *)[vgd_macos::input_panel_field_for_test() currentEditor];
		const size_t changesBeforeSelEsc = changes.size();
		// Select all ("hello"), start composition replacing selection, then press Escape.
		escEditor.selectedRange = NSMakeRange(0, escEditor.string.length);
		[escEditor setMarkedText:@"nihao" selectedRange:NSMakeRange(5, 0) replacementRange:NSMakeRange(0, escEditor.string.length)];
		check([escEditor hasMarkedText] && [escEditor.string isEqualToString:@"nihao"], @"composition replaced selection");
		check(changes.size() == changesBeforeSelEsc, @"no on_change while marked");
		check(vgd_macos::input_panel_simulate_command_for_test(@selector(cancelOperation:), escEditor), @"Escape handled while marked");
		check(![escEditor hasMarkedText] && [escEditor.string isEqualToString:@""], @"Escape cleared marked text in panel");
		check(changes.size() == changesBeforeSelEsc + 1 && changes.back() == "", @"Escape emits on_change(\"\") so Godot field matches panel");
		check(vgd_macos::input_panel_end(sEscSync), @"Escape-sync session ended");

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
