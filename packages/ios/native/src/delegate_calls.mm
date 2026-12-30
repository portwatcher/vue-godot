#import "delegate_calls.h"

#import <objc/message.h>
#import <objc/runtime.h>

namespace {

Class delegate() {
	return NSClassFromString(@"GDTAppDelegate");
}

} // namespace

bool vgi::before(SEL selector, void (^work)(id)) {
	Method method = class_getInstanceMethod(delegate(), selector);
	if (!method) {
		return false;
	}
	IMP original = method_getImplementation(method);
	IMP replacement;
	if (method_getNumberOfArguments(method) == 5) {
		replacement = imp_implementationWithBlock(^(id app, id first, id second, id last) {
			work(last);
			((void (*)(id, SEL, id, id, id))original)(app, selector, first, second, last);
		});
	} else {
		replacement = imp_implementationWithBlock(^(id app, id first, id last) {
			work(last);
			((void (*)(id, SEL, id, id))original)(app, selector, first, last);
		});
	}
	method_setImplementation(method, replacement);
	return true;
}

void vgi::handle(SEL selector, void (^work)(id)) {
	if (before(selector, work)) {
		return;
	}
	IMP added = imp_implementationWithBlock(^(id app, id first, id last) { work(last); });
	class_addMethod(delegate(), selector, added, "v@:@@");
	// UIKit looks once, when it gets its delegate, for the methods that it has.
	id<UIApplicationDelegate> app = UIApplication.sharedApplication.delegate;
	UIApplication.sharedApplication.delegate = nil;
	UIApplication.sharedApplication.delegate = app;
}
