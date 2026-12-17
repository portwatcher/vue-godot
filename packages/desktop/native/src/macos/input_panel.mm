// Non-activating NSPanel text input for macOS (see input_panel.h).
#include "input_panel.h"

#import <CoreGraphics/CoreGraphics.h>
#include <algorithm>

@interface VgdNonactivatingPanel : NSPanel
@end

@implementation VgdNonactivatingPanel

- (BOOL)canBecomeKeyWindow {
	return YES;
}

- (BOOL)canBecomeMainWindow {
	return NO;
}

// When NSApp is inactive, the app's main menu is not active so standard edit
// shortcuts (Cmd+C/V/X/A/Z) are routed directly to the field editor here.
- (BOOL)performKeyEquivalent:(NSEvent *)event {
	const NSEventModifierFlags mods = event.modifierFlags & NSEventModifierFlagDeviceIndependentFlagsMask;
	const BOOL cmdOnly = mods == NSEventModifierFlagCommand;
	const BOOL cmdShift = mods == (NSEventModifierFlagCommand | NSEventModifierFlagShift);
	NSString *chars = event.charactersIgnoringModifiers.lowercaseString;
	if (cmdOnly && [chars isEqualToString:@"c"]) {
		return [NSApp sendAction:@selector(copy:) to:nil from:self];
	}
	if (cmdOnly && [chars isEqualToString:@"v"]) {
		return [NSApp sendAction:@selector(paste:) to:nil from:self];
	}
	if (cmdOnly && [chars isEqualToString:@"x"]) {
		return [NSApp sendAction:@selector(cut:) to:nil from:self];
	}
	if (cmdOnly && [chars isEqualToString:@"a"]) {
		return [NSApp sendAction:@selector(selectAll:) to:nil from:self];
	}
	if (cmdOnly && [chars isEqualToString:@"z"]) {
		return [NSApp sendAction:@selector(undo:) to:nil from:self];
	}
	if (cmdShift && [chars isEqualToString:@"z"]) {
		return [NSApp sendAction:@selector(redo:) to:nil from:self];
	}
	return [super performKeyEquivalent:event];
}

@end

@interface VgdInputPanelController : NSObject <NSTextFieldDelegate, NSWindowDelegate> {
@public
	VgdNonactivatingPanel *_panel;
	NSTextField *_field;
	int64_t _activeSession;
	int64_t _nextSession;
	int32_t _maxLength;
	vgd_macos::InputPanelCallbacks _callbacks;
}
- (void)ensurePanel;
- (void)layoutFieldWithPaddingLeft:(CGFloat)left right:(CGFloat)right top:(CGFloat)top bottom:(CGFloat)bottom;
- (void)enforceMaxLength;
- (void)closeActiveWithReason:(const char *)reason notify:(BOOL)notify;
- (void)submitActive;
@end

@implementation VgdInputPanelController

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

	_field = [[NSTextField alloc] initWithFrame:NSMakeRect(10, 4, 180, 26)];
	_field.bordered = NO;
	_field.bezeled = NO;
	_field.drawsBackground = NO;
	_field.focusRingType = NSFocusRingTypeNone;
	_field.editable = YES;
	_field.selectable = YES;
	_field.usesSingleLineMode = YES;
	_field.lineBreakMode = NSLineBreakByClipping;
	if (_field.cell != nil) {
		_field.cell.scrollable = YES;
		_field.cell.wraps = NO;
	}
	_field.delegate = self;
	[_panel.contentView addSubview:_field];
}

- (void)layoutFieldWithPaddingLeft:(CGFloat)left right:(CGFloat)right top:(CGFloat)top bottom:(CGFloat)bottom {
	if (_panel == nil || _field == nil) {
		return;
	}
	const NSSize content = _panel.contentView.bounds.size;
	const CGFloat clampedLeft = MAX(0.0, left);
	const CGFloat clampedRight = MAX(0.0, right);
	const CGFloat width = MAX(1.0, content.width - clampedLeft - clampedRight);
	const CGFloat fontHeight = _field.font != nil ? ceil(_field.font.ascender - _field.font.descender + _field.font.leading) + 4.0 : 20.0;
	const CGFloat availHeight = MAX(1.0, content.height - MAX(0.0, top) - MAX(0.0, bottom));
	const CGFloat fieldHeight = MIN(availHeight, MAX(fontHeight, 16.0));
	const CGFloat y = floor((content.height - fieldHeight) * 0.5);
	_field.frame = NSMakeRect(clampedLeft, y, width, fieldHeight);
}

- (void)enforceMaxLength {
	if (_maxLength <= 0 || _field == nil) {
		return;
	}
	NSString *value = _field.stringValue ?: @"";
	if ((int64_t)value.length > (int64_t)_maxLength) {
		_field.stringValue = [value substringToIndex:(NSUInteger)_maxLength];
	}
}

- (void)closeActiveWithReason:(const char *)reason notify:(BOOL)notify {
	const int64_t session = _activeSession;
	vgd_macos::InputPanelCallbacks callbacks = _callbacks;
	_activeSession = 0;
	_callbacks = {};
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
	[self enforceMaxLength];
	const std::string text = _field.stringValue != nil ? std::string(_field.stringValue.UTF8String) : std::string();
	vgd_macos::InputPanelCallbacks callbacks = _callbacks;
	_activeSession = 0;
	_callbacks = {};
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
	[self enforceMaxLength];
	if (_callbacks.on_change) {
		const std::string text = _field.stringValue != nil ? std::string(_field.stringValue.UTF8String) : std::string();
		_callbacks.on_change(_activeSession, text);
	}
}

- (BOOL)control:(NSControl *)control textView:(NSTextView *)textView doCommandBySelector:(SEL)commandSelector {
	(void)control;
	(void)textView;
	if (commandSelector == @selector(insertNewline:)) {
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
	[ctrl layoutFieldWithPaddingLeft:(CGFloat)config.padding_left
							   right:(CGFloat)config.padding_right
								 top:(CGFloat)config.padding_top
							  bottom:(CGFloat)config.padding_bottom];
}

} // namespace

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

	const NSRect content = [parent_window contentRectForFrameRect:parent_window.frame];
	const NSRect panelFrame = panel_screen_rect_for_content(content, config.x, config.y, config.width, config.height);
	[ctrl->_panel setFrame:panelFrame display:NO];
	ctrl->_panel.level = MAX(parent_window.level, (NSWindowLevel)NSFloatingWindowLevel);
	apply_style(ctrl, config);
	NSString *initial = [NSString stringWithUTF8String:config.text.c_str()] ?: @"";
	ctrl->_field.stringValue = initial;
	[ctrl enforceMaxLength];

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
	if (update_rect && parent_window != nil) {
		const NSRect content = [parent_window contentRectForFrameRect:parent_window.frame];
		const NSRect panelFrame = panel_screen_rect_for_content(content, config.x, config.y, config.width, config.height);
		[ctrl->_panel setFrame:panelFrame display:YES];
		[ctrl layoutFieldWithPaddingLeft:(CGFloat)config.padding_left
								   right:(CGFloat)config.padding_right
									 top:(CGFloat)config.padding_top
								  bottom:(CGFloat)config.padding_bottom];
	}
	if (update_text) {
		NSString *value = [NSString stringWithUTF8String:config.text.c_str()] ?: @"";
		ctrl->_field.stringValue = value;
		[ctrl enforceMaxLength];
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
		g_controller->_field.delegate = nil;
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

void input_panel_simulate_submit_for_test() {
	if (g_controller != nil) {
		[g_controller control:g_controller->_field textView:(NSTextView *)[g_controller->_panel fieldEditor:YES forObject:g_controller->_field] doCommandBySelector:@selector(insertNewline:)];
	}
}

void input_panel_simulate_escape_for_test() {
	if (g_controller != nil) {
		[g_controller control:g_controller->_field textView:(NSTextView *)[g_controller->_panel fieldEditor:YES forObject:g_controller->_field] doCommandBySelector:@selector(cancelOperation:)];
	}
}

void input_panel_simulate_resign_for_test() {
	if (g_controller != nil) {
		[g_controller windowDidResignKey:[NSNotification notificationWithName:NSWindowDidResignKeyNotification object:g_controller->_panel]];
	}
}

} // namespace vgd_macos
