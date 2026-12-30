#import "notifications.h"

#import <UserNotifications/UserNotifications.h>

static NSString *const kOpenUrl = @"vuegodot.openUrl";

@interface VGINotifications () <UNUserNotificationCenterDelegate>
@end

@implementation VGINotifications {
	void (^_opened)(NSString *);
	VGIReport _pushed;
	VGIReport _pushOpened;
}

- (instancetype)initWithOpened:(void (^)(NSString *))opened pushed:(VGIReport)pushed pushOpened:(VGIReport)pushOpened {
	if ((self = [super init])) {
		_opened = [opened copy];
		_pushed = [pushed copy];
		_pushOpened = [pushOpened copy];
		UNUserNotificationCenter.currentNotificationCenter.delegate = self;
	}
	return self;
}

- (void)show:(NSDictionary *)options {
	UNMutableNotificationContent *content = [UNMutableNotificationContent new];
	content.title = options[@"title"] ?: @"";
	content.body = options[@"body"] ?: @"";
	content.sound = UNNotificationSound.defaultSound;
	content.userInfo = @{ kOpenUrl : options[@"openUrl"] ?: @"" };
	UNNotificationRequest *request = [UNNotificationRequest requestWithIdentifier:options[@"id"] content:content trigger:nil];
	[UNUserNotificationCenter.currentNotificationCenter addNotificationRequest:request withCompletionHandler:nil];
}

- (void)cancel:(NSString *)identifier {
	UNUserNotificationCenter *center = UNUserNotificationCenter.currentNotificationCenter;
	[center removePendingNotificationRequestsWithIdentifiers:@[ identifier ]];
	[center removeDeliveredNotificationsWithIdentifiers:@[ identifier ]];
}

static BOOL isPush(UNNotification *notification) {
	return [notification.request.trigger isKindOfClass:UNPushNotificationTrigger.class];
}

/** As JSON text: only the server knows what is in it. */
static VGIEvent *messageOf(UNNotification *notification) {
	UNNotificationContent *content = notification.request.content;
	NSMutableDictionary *data = [content.userInfo mutableCopy];
	[data removeObjectForKey:@"aps"];
	NSDictionary *message = @{ @"id" : notification.request.identifier, @"title" : content.title, @"body" : content.body, @"data" : data };
	NSData *json = [NSJSONSerialization isValidJSONObject:message] ? [NSJSONSerialization dataWithJSONObject:message options:0 error:nil] : nil;
	return @{ @"message" : json ? [[NSString alloc] initWithData:json encoding:NSUTF8StringEncoding] : @"{}" };
}

/** Without this, iOS shows nothing while the app is in front. */
- (void)userNotificationCenter:(UNUserNotificationCenter *)center
		willPresentNotification:(UNNotification *)notification
		  withCompletionHandler:(void (^)(UNNotificationPresentationOptions))done {
	if (isPush(notification)) {
		_pushed(messageOf(notification));
	}
	done(UNNotificationPresentationOptionBanner | UNNotificationPresentationOptionList | UNNotificationPresentationOptionSound);
}

- (void)userNotificationCenter:(UNUserNotificationCenter *)center
		didReceiveNotificationResponse:(UNNotificationResponse *)response
				 withCompletionHandler:(void (^)(void))done {
	NSString *url = response.notification.request.content.userInfo[kOpenUrl];
	if (isPush(response.notification)) {
		_pushOpened(messageOf(response.notification));
	} else if (url.length > 0) {
		_opened(url);
	}
	done();
}

@end
