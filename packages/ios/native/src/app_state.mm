#import "app_state.h"

@implementation VGIAppState {
	NSArray *_observers;
}

- (instancetype)initWithReport:(VGIReport)report background:(void (^)(void))background active:(void (^)(void))active {
	if ((self = [super init])) {
		NSMutableArray *observers = [NSMutableArray new];
		__weak VGIAppState *weakSelf = self;
		void (^on)(NSNotificationName, NSString *, void (^)(void)) = ^(NSNotificationName name, NSString *state, void (^work)(void)) {
			[observers addObject:[NSNotificationCenter.defaultCenter addObserverForName:name object:nil queue:nil usingBlock:^(NSNotification *) {
				VGIAppState *strongSelf = weakSelf;
				if (strongSelf) {
					strongSelf->_background = [state isEqualToString:@"background"];
				}
				report(@{ @"state" : state, @"at" : @((long long)(NSDate.date.timeIntervalSince1970 * 1000)) });
				work();
			}]];
		};
		on(UIApplicationDidBecomeActiveNotification, @"active", active);
		on(UIApplicationWillResignActiveNotification, @"inactive", ^{});
		on(UIApplicationDidEnterBackgroundNotification, @"background", background);
		on(UIApplicationWillEnterForegroundNotification, @"inactive", ^{});
		_observers = observers;
	}
	return self;
}

- (void)stop {
	for (id observer in _observers) {
		[NSNotificationCenter.defaultCenter removeObserver:observer];
	}
	_observers = @[];
}

@end
