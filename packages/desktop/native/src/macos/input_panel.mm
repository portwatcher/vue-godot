// Non-activating NSPanel text input for macOS (see input_panel.h).
#include "input_panel.h"

#import <CoreGraphics/CoreGraphics.h>
#include <algorithm>

@interface VgdNonactivatingPanel : NSPanel
@property (nonatomic) BOOL secretMode;
- (BOOL)dispatchEditShortcut:(NSString *)chars modifiers:(NSEventModifierFlags)flags;
@end

@implementation VgdNonactivatingPanel

- (BOOL)canBecomeKeyWindow {
	return YES;
}

- (BOOL)canBecomeMainWindow {
	return NO;
}

- (BOOL)dispatchEditShortcut:(NSString *)chars modifiers:(NSEventModifierFlags)flags {
	const NSEventModifierFlags mask = NSEventModifierFlagCommand |
			NSEventModifierFlagShift |
			NSEventModifierFlagOption |
			NSEventModifierFlagControl;
	const NSEventModifierFlags mods = flags & mask;
	const BOOL cmdOnly = mods == NSEventModifierFlagCommand;
	const BOOL cmdShift = mods == (NSEventModifierFlagCommand | NSEventModifierFlagShift);
	NSString *lower = chars != nil ? chars.lowercaseString : @"";
	SEL action = nullptr;
	if (cmdOnly && [lower isEqualToString:@"c"]) {
		if (self.secretMode) {
			return YES; // Never copy secret password text.
		}
		action = @selector(copy:);
	} else if (cmdOnly && [lower isEqualToString:@"v"]) {
		action = @selector(paste:);
	} else if (cmdOnly && [lower isEqualToString:@"x"]) {
		if (self.secretMode) {
			return YES; // Never cut secret password text.
		}
		action = @selector(cut:);
	} else if (cmdOnly && [lower isEqualToString:@"a"]) {
		action = @selector(selectAll:);
	} else if (cmdOnly && [lower isEqualToString:@"z"]) {
		action = @selector(undo:);
	} else if (cmdShift && [lower isEqualToString:@"z"]) {
		action = @selector(redo:);
	}
	if (action == nullptr) {
		return NO;
	}
	for (NSResponder *responder = self.firstResponder; responder != nil; responder = responder.nextResponder) {
		if (responder == self) {
			continue;
		}
		if ([responder tryToPerform:action with:self]) {
			return YES;
		}
	}
	return NO;
}

// When NSApp is inactive, the app's main menu is not active so standard edit
// shortcuts (Cmd+C/V/X/A/Z) are routed directly to the panel's responder chain.
- (BOOL)performKeyEquivalent:(NSEvent *)event {
	if ([self dispatchEditShortcut:event.charactersIgnoringModifiers modifiers:event.modifierFlags]) {
		return YES;
	}
	return [super performKeyEquivalent:event];
}

@end

@interface VgdInputPanelController : NSObject <NSTextFieldDelegate, NSWindowDelegate> {
@public
	VgdNonactivatingPanel *_panel;
	NSTextField *_plainField;
	NSSecureTextField *_secureField;
	NSTextField *_field;
	__weak NSWindow *_parentWindow;
	NSMutableArray *_parentObservers;
	double _contentX;
	double _contentY;
	double _contentW;
	double _contentH;
	double _padLeft;
	double _padRight;
	double _padTop;
	double _padBottom;
	int64_t _activeSession;
	int64_t _nextSession;
	int32_t _maxLength;
	BOOL _secret;
	vgd_macos::InputPanelCallbacks _callbacks;
}
- (void)ensurePanel;
- (void)selectFieldSecret:(BOOL)secret;
- (void)layoutField;
- (void)repositionFromParent;
- (void)installParentObservers:(NSWindow *)parent;
- (void)removeParentObservers;
- (BOOL)hasActiveMarkedText:(NSTextView *)editorOverride;
- (void)endFieldEditing;
- (void)enforceMaxLength:(NSTextView *)editorOverride;
- (void)closeActiveWithReason:(const char *)reason notify:(BOOL)notify;
- (void)submitActive;
@end

@implementation VgdInputPanelController

static void configure_text_field(NSTextField *field, id<NSTextFieldDelegate> delegate) {
	field.bordered = NO;
	field.bezeled = NO;
	field.drawsBackground = NO;
	field.focusRingType = NSFocusRingTypeNone;
	field.editable = YES;
	field.selectable = YES;
	field.usesSingleLineMode = YES;
	field.lineBreakMode = NSLineBreakByClipping;
	if (field.cell != nil) {
		field.cell.scrollable = YES;
		field.cell.wraps = NO;
	}
	field.delegate = delegate;
}

- (void)ensurePanel {
	if (_panel != nil) {
		return;
	}
	const NSWindowStyleMask mask = NSWindowStyleMaskBorderless | NSWindowStyleMaskNonactivatingPanel;
	_panel = [[VgdNonactivatingPanel alloc] initWithContentRect:NSMakeRect(0, 0, 200, 34)
													  styleMask:mask
														backing:NSBackingStoreBuffered
														  defer:NO];
	_panel.floatingPanel = YES;
	_panel.hidesOnDeactivate = NO;
	_panel.becomesKeyOnlyIfNeeded = NO;
	_panel.opaque = NO;
	_panel.backgroundColor = NSColor.clearColor;
	_panel.hasShadow = NO;
	_panel.level = NSFloatingWindowLevel;
	_panel.collectionBehavior = NSWindowCollectionBehaviorCanJoinAllSpaces |
			NSWindowCollectionBehaviorFullScreenAuxiliary |
			NSWindowCollectionBehaviorTransient |
			NSWindowCollectionBehaviorIgnoresCycle;
	_panel.delegate = self;

	_plainField = [[NSTextField alloc] initWithFrame:NSMakeRect(10, 4, 180, 26)];
	configure_text_field(_plainField, self);
	[_panel.contentView addSubview:_plainField];

	_secureField = [[NSSecureTextField alloc] initWithFrame:NSMakeRect(10, 4, 180, 26)];
	configure_text_field(_secureField, self);
	_secureField.hidden = YES;
	[_panel.contentView addSubview:_secureField];

	_field = _plainField;
	_parentObservers = [NSMutableArray array];
}

- (void)selectFieldSecret:(BOOL)secret {
	_secret = secret;
	_panel.secretMode = secret;
	_plainField.hidden = secret;
	_secureField.hidden = !secret;
	_field = secret ? _secureField : _plainField;
}

- (void)layoutField {
	if (_panel == nil || _field == nil) {
		return;
	}
	const NSSize content = _panel.contentView.bounds.size;
	const CGFloat clampedLeft = MAX(0.0, (CGFloat)_padLeft);
	const CGFloat clampedRight = MAX(0.0, (CGFloat)_padRight);
	const CGFloat width = MAX(1.0, content.width - clampedLeft - clampedRight);
	const CGFloat fontHeight = _field.font != nil ? ceil(_field.font.ascender - _field.font.descender + _field.font.leading) + 4.0 : 20.0;
	const CGFloat availHeight = MAX(1.0, content.height - MAX(0.0, (CGFloat)_padTop) - MAX(0.0, (CGFloat)_padBottom));
	const CGFloat fieldHeight = MIN(availHeight, MAX(fontHeight, 16.0));
	const CGFloat y = floor((content.height - fieldHeight) * 0.5);
	_field.frame = NSMakeRect(clampedLeft, y, width, fieldHeight);
}

- (void)repositionFromParent {
	NSWindow *parent = _parentWindow;
	if (_panel == nil || parent == nil) {
		return;
	}
	const NSRect content = [parent contentRectForFrameRect:parent.frame];
	const NSRect panelFrame = vgd_macos::panel_screen_rect_for_content(content, _contentX, _contentY, _contentW, _contentH);
	[_panel setFrame:panelFrame display:_panel.isVisible];
	[self layoutField];
}

- (void)removeParentObservers {
	if (_parentObservers != nil) {
		for (id token in _parentObservers) {
			[[NSNotificationCenter defaultCenter] removeObserver:token];
		}
		[_parentObservers removeAllObjects];
	}
	_parentWindow = nil;
}

- (void)installParentObservers:(NSWindow *)parent {
	[self removeParentObservers];
	if (parent == nil) {
		return;
	}
	_parentWindow = parent;
	NSNotificationCenter *center = [NSNotificationCenter defaultCenter];
	__weak VgdInputPanelController *weakSelf = self;
	for (NSNotificationName name in @[ NSWindowDidMoveNotification, NSWindowDidResizeNotification ]) {
		[_parentObservers addObject:[center addObserverForName:name
														object:parent
														 queue:[NSOperationQueue mainQueue]
													usingBlock:^(NSNotification *) {
														VgdInputPanelController *strongSelf = weakSelf;
														if (strongSelf != nil && strongSelf->_activeSession > 0) {
															[strongSelf repositionFromParent];
														}
													}]];
	}
	[_parentObservers addObject:[center addObserverForName:NSWindowWillCloseNotification
													object:parent
													 queue:[NSOperationQueue mainQueue]
												usingBlock:^(NSNotification *) {
													VgdInputPanelController *strongSelf = weakSelf;
													if (strongSelf != nil && strongSelf->_activeSession > 0) {
														[strongSelf closeActiveWithReason:"parent-closed" notify:YES];
													}
												}]];
}

- (BOOL)hasActiveMarkedText:(NSTextView *)editorOverride {
	NSText *editor = editorOverride != nil ? (NSText *)editorOverride : [_field currentEditor];
	if (editor != nil && [editor isKindOfClass:[NSTextView class]]) {
		return [(NSTextView *)editor hasMarkedText];
	}
	return NO;
}

- (void)endFieldEditing {
	if (_field != nil) {
		NSText *editor = [_field currentEditor];
		if (editor != nil && [editor isKindOfClass:[NSTextView class]]) {
			NSTextView *tv = (NSTextView *)editor;
			if ([tv hasMarkedText]) {
				[tv unmarkText];
			}
			NSTextInputContext *ctx = [tv inputContext];
			[ctx discardMarkedText];
			[ctx deactivate];
		}
	}
	if (_panel != nil) {
		[_panel makeFirstResponder:nil];
	}
}

- (void)enforceMaxLength:(NSTextView *)editorOverride {
	if (_maxLength <= 0 || _field == nil) {
		return;
	}
	// Never truncate while an IME has uncommitted marked text.
	if ([self hasActiveMarkedText:editorOverride]) {
		return;
	}
	NSString *value = _field.stringValue ?: @"";
	NSString *truncated = vgd_macos::truncate_code_points(value, _maxLength);
	if (![truncated isEqualToString:value]) {
		NSText *editor = editorOverride != nil ? (NSText *)editorOverride : [_field currentEditor];
		const NSRange previous = editor != nil ? editor.selectedRange : NSMakeRange(truncated.length, 0);
		_field.stringValue = truncated;
		if (editor != nil) {
			const NSUInteger maxLen = truncated.length;
			const NSUInteger loc = MIN(previous.location, maxLen);
			const NSUInteger len = MIN(previous.length, maxLen - loc);
			editor.selectedRange = NSMakeRange(loc, len);
		}
	}
}

- (void)closeActiveWithReason:(const char *)reason notify:(BOOL)notify {
	const int64_t session = _activeSession;
	vgd_macos::InputPanelCallbacks callbacks = _callbacks;
	_activeSession = 0;
	_callbacks = {};
	[self removeParentObservers];
	[self endFieldEditing];
	if (_panel != nil) {
		[_panel orderOut:nil];
	}
	if (notify && session > 0 && callbacks.on_end) {
		callbacks.on_end(session, reason ? std::string(reason) : std::string("ended"));
	}
}

- (void)submitActive {
	const int64_t session = _activeSession;
	if (session <= 0) {
		return;
	}
	[self enforceMaxLength:nil];
	const std::string text = vgd_macos::nsstring_to_utf8(_field.stringValue);
	vgd_macos::InputPanelCallbacks callbacks = _callbacks;
	_activeSession = 0;
	_callbacks = {};
	[self removeParentObservers];
	[self endFieldEditing];
	if (_panel != nil) {
		[_panel orderOut:nil];
	}
	if (callbacks.on_submit) {
		callbacks.on_submit(session, text);
	}
}

- (void)controlTextDidChange:(NSNotification *)notification {
	(void)notification;
	if (_activeSession <= 0) {
		return;
	}
	[self enforceMaxLength:nil];
	if (_callbacks.on_change) {
		_callbacks.on_change(_activeSession, vgd_macos::nsstring_to_utf8(_field.stringValue));
	}
}

- (BOOL)control:(NSControl *)control textView:(NSTextView *)textView doCommandBySelector:(SEL)commandSelector {
	(void)control;
	// Let active IME composition handle Return/Escape before submitting or closing.
	if ([self hasActiveMarkedText:textView]) {
		return NO;
	}
	if (commandSelector == @selector(insertNewline:) ||
			commandSelector == @selector(insertNewlineIgnoringFieldEditor:)) {
		[self submitActive];
		return YES;
	}
	if (commandSelector == @selector(cancelOperation:)) {
		[self closeActiveWithReason:"escape" notify:YES];
		return YES;
	}
	return NO;
}

- (void)windowDidResignKey:(NSNotification *)notification {
	(void)notification;
	if (_activeSession > 0) {
		[self closeActiveWithReason:"resign" notify:YES];
	}
}

@end

namespace vgd_macos {

namespace {

VgdInputPanelController *g_controller = nil;

VgdInputPanelController *controller() {
	if (g_controller == nil) {
		g_controller = [[VgdInputPanelController alloc] init];
	}
	return g_controller;
}

NSColor *make_color(const InputPanelColor &c) {
	return [NSColor colorWithSRGBRed:(CGFloat)c.r green:(CGFloat)c.g blue:(CGFloat)c.b alpha:(CGFloat)c.a];
}

void apply_style(VgdInputPanelController *ctrl, const InputPanelConfig &config) {
	const CGFloat fontSize = config.font_size > 0.0 ? (CGFloat)config.font_size : 14.0;
	NSFont *font = [NSFont systemFontOfSize:fontSize];
	ctrl->_field.font = font;
	ctrl->_field.textColor = make_color(config.text_color);
	NSString *placeholder = [NSString stringWithUTF8String:config.placeholder.c_str()] ?: @"";
	NSDictionary *attrs = @{
		NSFontAttributeName : font,
		NSForegroundColorAttributeName : make_color(config.placeholder_color),
	};
	ctrl->_field.placeholderAttributedString = [[NSAttributedString alloc] initWithString:placeholder attributes:attrs];
	ctrl->_maxLength = config.max_length;
	ctrl->_padLeft = config.padding_left;
	ctrl->_padRight = config.padding_right;
	ctrl->_padTop = config.padding_top;
	ctrl->_padBottom = config.padding_bottom;
	[ctrl layoutField];
}

} // namespace

std::string nsstring_to_utf8(NSString *str) {
	if (str == nil) {
		return std::string();
	}
	const char *utf8 = str.UTF8String;
	return utf8 != nullptr ? std::string(utf8) : std::string();
}

NSString *truncate_code_points(NSString *value, int32_t max_code_points) {
	if (value == nil || max_code_points <= 0) {
		return value ?: @"";
	}
	const NSUInteger utf16Len = value.length;
	NSUInteger index = 0;
	int32_t count = 0;
	while (index < utf16Len && count < max_code_points) {
		const unichar unit = [value characterAtIndex:index];
		const bool highSurrogate = unit >= 0xD800 && unit <= 0xDBFF;
		if (highSurrogate && index + 1 < utf16Len) {
			const unichar next = [value characterAtIndex:index + 1];
			if (next >= 0xDC00 && next <= 0xDFFF) {
				index += 2;
				count += 1;
				continue;
			}
		}
		index += 1;
		count += 1;
	}
	if (index >= utf16Len) {
		return value;
	}
	return [value substringToIndex:index];
}

NSRect panel_screen_rect_for_content(NSRect content_screen_rect, double x, double y, double width, double height) {
	const CGFloat w = MAX(1.0, (CGFloat)width);
	const CGFloat h = MAX(1.0, (CGFloat)height);
	const CGFloat screen_x = content_screen_rect.origin.x + (CGFloat)x;
	const CGFloat screen_y = content_screen_rect.origin.y + content_screen_rect.size.height - (CGFloat)y - h;
	return NSMakeRect(screen_x, screen_y, w, h);
}

bool should_restore_app_on_space(int32_t target_pid, bool app_was_already_active, const std::vector<int32_t> &active_space_pids) {
	if (app_was_already_active || target_pid <= 0) {
		return false;
	}
	return std::find(active_space_pids.begin(), active_space_pids.end(), target_pid) != active_space_pids.end();
}

std::vector<int32_t> active_space_window_pids() {
	std::vector<int32_t> pids;
	CFArrayRef list = CGWindowListCopyWindowInfo(
			kCGWindowListOptionOnScreenOnly | kCGWindowListExcludeDesktopElements,
			kCGNullWindowID);
	if (list == nullptr) {
		return pids;
	}
	NSArray *windows = (__bridge_transfer NSArray *)list;
	for (NSDictionary *entry in windows) {
		const int layer = [entry[(id)kCGWindowLayer] intValue];
		const double alpha = [entry[(id)kCGWindowAlpha] doubleValue];
		if (layer != 0 || alpha <= 0.0) {
			continue;
		}
		const int32_t pid = [entry[(id)kCGWindowOwnerPID] intValue];
		if (pid > 0 && std::find(pids.begin(), pids.end(), pid) == pids.end()) {
			pids.push_back(pid);
		}
	}
	return pids;
}

int64_t input_panel_begin(NSWindow *parent_window, const InputPanelConfig &config, InputPanelCallbacks callbacks) {
	if (parent_window == nil) {
		return 0;
	}
	VgdInputPanelController *ctrl = controller();
	[ctrl ensurePanel];
	if (ctrl->_activeSession > 0) {
		[ctrl closeActiveWithReason:"replaced" notify:YES];
	}
	const int64_t session = ++ctrl->_nextSession;
	ctrl->_activeSession = session;
	ctrl->_callbacks = std::move(callbacks);
	[ctrl selectFieldSecret:config.secret ? YES : NO];

	ctrl->_contentX = config.x;
	ctrl->_contentY = config.y;
	ctrl->_contentW = config.width;
	ctrl->_contentH = config.height;
	[ctrl installParentObservers:parent_window];
	[ctrl repositionFromParent];
	ctrl->_panel.level = MAX(parent_window.level, (NSWindowLevel)NSFloatingWindowLevel);
	apply_style(ctrl, config);
	NSString *initial = [NSString stringWithUTF8String:config.text.c_str()] ?: @"";
	ctrl->_field.stringValue = initial;
	[ctrl enforceMaxLength:nil];

	if (!config.no_order) {
		[ctrl->_panel orderWindow:NSWindowAbove relativeTo:parent_window.windowNumber];
		[ctrl->_panel makeKeyWindow];
		[ctrl->_panel makeFirstResponder:ctrl->_field];
		NSText *editor = [ctrl->_panel fieldEditor:YES forObject:ctrl->_field];
		if (editor != nil) {
			editor.selectedRange = NSMakeRange(ctrl->_field.stringValue.length, 0);
			if ([editor isKindOfClass:[NSTextView class]]) {
				NSTextInputContext *context = [(NSTextView *)editor inputContext];
				[context activate];
			}
		}
	}
	return session;
}

bool input_panel_update(int64_t session, NSWindow *parent_window, const InputPanelConfig &config, bool update_rect, bool update_text) {
	VgdInputPanelController *ctrl = g_controller;
	if (ctrl == nil || session <= 0 || ctrl->_activeSession != session) {
		return false;
	}
	if (update_rect) {
		ctrl->_contentX = config.x;
		ctrl->_contentY = config.y;
		ctrl->_contentW = config.width;
		ctrl->_contentH = config.height;
		ctrl->_padLeft = config.padding_left;
		ctrl->_padRight = config.padding_right;
		ctrl->_padTop = config.padding_top;
		ctrl->_padBottom = config.padding_bottom;
		if (parent_window != nil && parent_window != ctrl->_parentWindow) {
			[ctrl installParentObservers:parent_window];
		}
		[ctrl repositionFromParent];
	}
	if (update_text && ![ctrl hasActiveMarkedText:nil]) {
		NSString *value = [NSString stringWithUTF8String:config.text.c_str()] ?: @"";
		ctrl->_field.stringValue = value;
		[ctrl enforceMaxLength:nil];
	}
	return true;
}

bool input_panel_end(int64_t session) {
	VgdInputPanelController *ctrl = g_controller;
	if (ctrl == nil || ctrl->_activeSession <= 0) {
		return false;
	}
	if (session > 0 && ctrl->_activeSession != session) {
		return false;
	}
	[ctrl closeActiveWithReason:"ended" notify:NO];
	return true;
}

void input_panel_shutdown() {
	if (g_controller != nil) {
		[g_controller closeActiveWithReason:"shutdown" notify:NO];
		g_controller->_panel.delegate = nil;
		g_controller->_plainField.delegate = nil;
		g_controller->_secureField.delegate = nil;
		[g_controller->_panel close];
		g_controller = nil;
	}
}

NSPanel *input_panel_instance_for_test() {
	return g_controller != nil ? g_controller->_panel : nil;
}

NSTextField *input_panel_field_for_test() {
	return g_controller != nil ? g_controller->_field : nil;
}

int64_t input_panel_active_session_for_test() {
	return g_controller != nil ? g_controller->_activeSession : 0;
}

void input_panel_simulate_change_for_test(const std::string &text) {
	if (g_controller == nil || g_controller->_field == nil) {
		return;
	}
	g_controller->_field.stringValue = [NSString stringWithUTF8String:text.c_str()] ?: @"";
	[g_controller controlTextDidChange:[NSNotification notificationWithName:NSControlTextDidChangeNotification object:g_controller->_field]];
}

bool input_panel_simulate_command_for_test(SEL selector, NSTextView *editor_override) {
	if (g_controller == nil || g_controller->_field == nil) {
		return false;
	}
	NSTextView *tv = editor_override != nil ? editor_override : (NSTextView *)[g_controller->_panel fieldEditor:YES forObject:g_controller->_field];
	return [g_controller control:g_controller->_field textView:tv doCommandBySelector:selector];
}

void input_panel_simulate_resign_for_test() {
	if (g_controller != nil) {
		[g_controller windowDidResignKey:[NSNotification notificationWithName:NSWindowDidResignKeyNotification object:g_controller->_panel]];
	}
}

void input_panel_simulate_parent_move_for_test(NSWindow *parent_window) {
	if (parent_window != nil) {
		[[NSNotificationCenter defaultCenter] postNotificationName:NSWindowDidMoveNotification object:parent_window];
	}
}

void input_panel_simulate_parent_close_for_test(NSWindow *parent_window) {
	if (parent_window != nil) {
		[[NSNotificationCenter defaultCenter] postNotificationName:NSWindowWillCloseNotification object:parent_window];
	}
}

bool input_panel_simulate_key_equivalent_for_test(NSString *chars, NSEventModifierFlags modifiers) {
	if (g_controller == nil || g_controller->_panel == nil) {
		return false;
	}
	return [g_controller->_panel dispatchEditShortcut:chars modifiers:modifiers];
}

} // namespace vgd_macos
