#import "window_insets.h"

#import <objc/runtime.h>

/** A view without a picture: iOS tells it about a new safe area, and it moves with the keyboard. */
@interface VGIInsetsProbe : UIView
@property(nonatomic, copy) void (^onChange)(void);
@end

@implementation VGIInsetsProbe
- (void)safeAreaInsetsDidChange {
	[super safeAreaInsetsDidChange];
	self.onChange();
}
- (void)layoutSubviews {
	[super layoutSubviews];
	self.onChange();
}
@end

static UIStatusBarStyle barStyle = UIStatusBarStyleDefault;

@implementation VGIWindowInsets {
	VGIReport _report;
	VGIInsetsProbe *_probe;
	/** As high as the keyboard; its animation is the one of the keyboard. */
	UIView *_keyboard;
	CGFloat _keyboardTarget;
	VGIEvent *_last;
}

- (instancetype)initWithReport:(VGIReport)report {
	if ((self = [super init])) {
		_report = [report copy];
		_last = @{};
		[NSNotificationCenter.defaultCenter addObserver:self selector:@selector(keyboardMoves:) name:UIKeyboardWillChangeFrameNotification object:nil];
		[NSNotificationCenter.defaultCenter addObserver:self selector:@selector(keyboardMoves:) name:UIKeyboardWillHideNotification object:nil];
	}
	return self;
}

/** The view of the game, with the probe on it. */
- (UIView *)view {
	UIView *view = vgi::game().viewIfLoaded;
	if (view && _probe.superview != view) {
		__weak VGIWindowInsets *weakSelf = self;
		_probe = [[VGIInsetsProbe alloc] initWithFrame:view.bounds];
		_probe.onChange = ^{ [weakSelf changed]; };
		_probe.userInteractionEnabled = NO;
		_probe.autoresizingMask = UIViewAutoresizingFlexibleWidth | UIViewAutoresizingFlexibleHeight;
		_keyboard = [[UIView alloc] initWithFrame:CGRectMake(0, 0, 1, _keyboardTarget)];
		[_probe addSubview:_keyboard];
		[view addSubview:_probe];
	}
	return view;
}

- (void)keyboardMoves:(NSNotification *)notification {
	UIView *view = [self view];
	if (!view) {
		return;
	}
	NSDictionary *info = notification.userInfo;
	CGRect frame = [view convertRect:[info[UIKeyboardFrameEndUserInfoKey] CGRectValue] fromCoordinateSpace:UIScreen.mainScreen.coordinateSpace];
	BOOL hides = [notification.name isEqualToString:UIKeyboardWillHideNotification];
	_keyboardTarget = hides ? 0 : MAX(0, CGRectGetMaxY(view.bounds) - CGRectGetMinY(frame));
	CGRect tracked = CGRectMake(0, 0, 1, _keyboardTarget);
	UIViewAnimationOptions curve = [info[UIKeyboardAnimationCurveUserInfoKey] unsignedIntegerValue] << 16;
	[UIView animateWithDuration:[info[UIKeyboardAnimationDurationUserInfoKey] doubleValue]
						  delay:0
						options:curve | UIViewAnimationOptionBeginFromCurrentState
					 animations:^{ self->_keyboard.frame = tracked; }
					 completion:nil];
	[self changed];
}

- (void)changed {
	NSMutableDictionary *now = [[self read] mutableCopy];
	// JavaScript follows the moving keyboard by itself, from the first report to the end of the animation.
	[now removeObjectForKey:@"keyboardNow"];
	if (![now isEqualToDictionary:_last]) {
		_last = now;
		_report(now);
	}
}

- (VGIEvent *)read {
	UIView *view = [self view];
	if (!view.window) {
		return @{};
	}
	CGFloat scale = vgi::pixels();
	UIEdgeInsets safe = view.safeAreaInsets;
	UIEdgeInsets cutout = view.window.safeAreaInsets;
	CGFloat statusBar = view.window.windowScene.statusBarManager.statusBarFrame.size.height;
	// The animation of a frame changes the bounds and the position; the bounds have the height.
	CGFloat keyboard = (_keyboard.layer.presentationLayer ?: _keyboard.layer).bounds.size.height;
	NSNumber * (^pixel)(CGFloat) = ^(CGFloat points) { return @((NSInteger)round(points * scale)); };
	BOOL upright = view.bounds.size.height >= view.bounds.size.width;
	return @{
		@"statusBar" : pixel(statusBar),
		@"navigationBar" : pixel(cutout.bottom),
		@"keyboard" : pixel(_keyboardTarget),
		@"keyboardNow" : pixel(keyboard),
		@"keyboardVisible" : @(_keyboardTarget > 0),
		// The camera is behind the top in portrait. iOS gives the same margin on both sides in landscape.
		@"cutoutTop" : pixel(upright ? cutout.top : 0),
		@"cutoutRight" : pixel(cutout.right),
		@"cutoutBottom" : @0,
		@"cutoutLeft" : pixel(cutout.left),
		@"safeTop" : pixel(safe.top),
		@"safeRight" : pixel(safe.right),
		@"safeBottom" : pixel(safe.bottom),
		@"safeLeft" : pixel(safe.left),
	};
}

- (void)setBars:(NSString *)style {
	UIStatusBarStyle next = [style isEqualToString:@"light"] ? UIStatusBarStyleDarkContent : UIStatusBarStyleLightContent;
	UIViewController *root = vgi::game().view.window.rootViewController;
	if (!root || next == barStyle) {
		return;
	}
	barStyle = next;
	// The controller that iOS asks is one of SwiftUI, which does not ask the game.
	// Godot gives it its other wishes for the window in the same way.
	SEL selector = @selector(preferredStatusBarStyle);
	const char *types = method_getTypeEncoding(class_getInstanceMethod(UIViewController.class, selector));
	class_replaceMethod(root.class, selector, imp_implementationWithBlock(^UIStatusBarStyle(id) { return barStyle; }), types);
	[root setNeedsStatusBarAppearanceUpdate];
}

@end
