#import "app_links.h"
#import "delegate_calls.h"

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
		__weak VGIAppLinks *weakSelf = self;
		bool found = vgi::before(@selector(scene:willConnectToSession:options:), ^(id argument) {
			NSURL *url = [[argument URLContexts] anyObject].URL;
			if (url) {
				[weakSelf setInitial:url.absoluteString];
			}
		});
		found &= vgi::before(@selector(scene:openURLContexts:), ^(id argument) {
			for (UIOpenURLContext *context in argument) {
				[weakSelf deliver:context.URL.absoluteString];
			}
		});
		if (!found) {
			NSLog(@"[vuegodot_ios] Godot's app delegate has changed: links do not reach this app.");
		}
	}
	return self;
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
