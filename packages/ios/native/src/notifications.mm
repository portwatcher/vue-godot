#import "notifications.h"

#import <UserNotifications/UserNotifications.h>

static NSString *const kOpenUrl = @"vuegodot.openUrl";

@interface VGINotifications () <UNUserNotificationCenterDelegate>
@end

@implementation VGINotifications {
	void (^_opened)(NSString *);
}

- (instancetype)initWithOpened:(void (^)(NSString *))opened {
	if ((self = [super init])) {
		_opened = [opened copy];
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

/** Without this, iOS shows nothing while the app is in front. */
- (void)userNotificationCenter:(UNUserNotificationCenter *)center
		willPresentNotification:(UNNotification *)notification
		  withCompletionHandler:(void (^)(UNNotificationPresentationOptions))done {
	done(UNNotificationPresentationOptionBanner | UNNotificationPresentationOptionList | UNNotificationPresentationOptionSound);
}

- (void)userNotificationCenter:(UNUserNotificationCenter *)center
		didReceiveNotificationResponse:(UNNotificationResponse *)response
				 withCompletionHandler:(void (^)(void))done {
	NSString *url = response.notification.request.content.userInfo[kOpenUrl];
	if (url.length > 0) {
		_opened(url);
	}
	done();
}

@end
