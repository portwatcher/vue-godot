#import "app_links.h"

#import <objc/message.h>
#import <objc/runtime.h>

@implementation VGIAppLinks {
	void (^_later)(NSString *);
	NSString *_initial;
}

- (instancetype)initWithLater:(void (^)(NSString *))later {
	if ((self = [super init])) {
		_later = [later copy];
		_initial = @"";
		// Godot's delegate hands these calls to its list of services. A new
		// service cannot go into the list here: Godot reads the list while it
		// starts the engine, and that loads this library.
		Class app = NSClassFromString(@"GDTAppDelegate");
		__weak VGIAppLinks *weakSelf = self;
		[self before:@selector(scene:willConnectToSession:options:) of:app run:^(id argument) {
			NSURL *url = [[argument URLContexts] anyObject].URL;
			if (url) {
				[weakSelf setInitial:url.absoluteString];
			}
		}];
		[self before:@selector(scene:openURLContexts:) of:app run:^(id argument) {
			for (UIOpenURLContext *context in argument) {
				[weakSelf deliver:context.URL.absoluteString];
			}
		}];
	}
	return self;
}

/** Runs `work` with the last argument of a method, and then the method. */
- (void)before:(SEL)selector of:(Class)type run:(void (^)(id))work {
	Method method = class_getInstanceMethod(type, selector);
	if (!method) {
		NSLog(@"[vuegodot_ios] Godot's app has no %@: links do not reach this app.", NSStringFromSelector(selector));
		return;
	}
	IMP original = method_getImplementation(method);
	IMP replacement;
	if (method_getNumberOfArguments(method) == 5) {
		replacement = imp_implementationWithBlock(^(id app, id scene, id session, id last) {
			work(last);
			((void (*)(id, SEL, id, id, id))original)(app, selector, scene, session, last);
		});
	} else {
		replacement = imp_implementationWithBlock(^(id app, id scene, id last) {
			work(last);
			((void (*)(id, SEL, id, id))original)(app, selector, scene, last);
		});
	}
	method_setImplementation(method, replacement);
}

- (void)setInitial:(NSString *)url {
	@synchronized(self) {
		_initial = url;
	}
}

- (void)deliver:(NSString *)url {
	_later(url);
}

- (NSString *)takeInitial {
	@synchronized(self) {
		return _initial;
	}
}

@end
