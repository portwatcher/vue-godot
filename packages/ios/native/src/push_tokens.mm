#import "push_tokens.h"
#import "delegate_calls.h"

static NSString *hex(NSData *token) {
	NSMutableString *text = [NSMutableString stringWithCapacity:token.length * 2];
	const uint8_t *bytes = static_cast<const uint8_t *>(token.bytes);
	for (NSUInteger index = 0; index < token.length; index++) {
		[text appendFormat:@"%02x", bytes[index]];
	}
	return text;
}

/** From the profile that the app was signed with; an app of the store has none. */
static NSString *environment() {
#if TARGET_OS_SIMULATOR
	return @"development";
#else
	NSString *path = [NSBundle.mainBundle pathForResource:@"embedded" ofType:@"mobileprovision"];
	NSString *profile = path ? [NSString stringWithContentsOfFile:path encoding:NSISOLatin1StringEncoding error:nil] : nil;
	NSString *value = [[profile componentsSeparatedByString:@"<key>aps-environment</key>"] lastObject];
	NSRange end = value ? [value rangeOfString:@"</string>"] : NSMakeRange(NSNotFound, 0);
	BOOL development = end.location != NSNotFound && [[value substringToIndex:end.location] hasSuffix:@">development"];
	return development ? @"development" : @"production";
#endif
}

@implementation VGIPushTokens {
	VGIReport _report;
	BOOL _listens;
}

- (instancetype)initWithReport:(VGIReport)report {
	if ((self = [super init])) {
		_report = [report copy];
	}
	return self;
}

- (void)request {
	if (!_listens) {
		_listens = YES;
		VGIReport report = _report;
		vgi::handle(@selector(application:didRegisterForRemoteNotificationsWithDeviceToken:), ^(id token) {
			report(@{ @"ok" : @YES, @"service" : @"apns", @"token" : hex(token), @"environment" : environment() });
		});
		vgi::handle(@selector(application:didFailToRegisterForRemoteNotificationsWithError:), ^(id error) {
			report(@{ @"ok" : @NO, @"error" : [error localizedDescription] ?: @"" });
		});
	}
	[UIApplication.sharedApplication registerForRemoteNotifications];
}

@end
