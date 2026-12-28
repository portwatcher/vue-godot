#import "support.h"

/** The class of Godot's own app that knows the view controller; an engine without it has another app. */
@protocol VGIGodotApp
+ (UIViewController *)viewController;
@end

namespace vgi {

UIViewController *game() {
	Class<VGIGodotApp> app = NSClassFromString(@"GDTAppDelegateService");
	return [(id)app respondsToSelector:@selector(viewController)] ? [app viewController] : nil;
}

UIViewController *presenter() {
	UIViewController *top = game().view.window.rootViewController;
	while (top.presentedViewController && !top.presentedViewController.isBeingDismissed) {
		top = top.presentedViewController;
	}
	return top;
}

CGFloat pixels() {
	return game().viewIfLoaded.contentScaleFactor ?: UIScreen.mainScreen.scale;
}

} // namespace vgi
