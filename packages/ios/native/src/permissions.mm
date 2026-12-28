#import "permissions.h"

#import <AVFoundation/AVFoundation.h>
#import <UserNotifications/UserNotifications.h>

@implementation VGIPermissions {
	VGIReport _report;
	/** iOS gives this one only in a callback. */
	NSString *_notifications;
}

- (instancetype)initWithReport:(VGIReport)report {
	if ((self = [super init])) {
		_report = [report copy];
		_notifications = @"prompt";
		[self refresh];
	}
	return self;
}

static AVMediaType mediaOf(NSString *name) {
	if ([name isEqualToString:@"camera"]) {
		return AVMediaTypeVideo;
	}
	return [name isEqualToString:@"microphone"] ? AVMediaTypeAudio : nil;
}

- (NSString *)query:(NSString *)name {
	if ([name isEqualToString:@"notifications"]) {
		return _notifications;
	}
	AVMediaType media = mediaOf(name);
	if (!media) {
		return @"unknown";
	}
	switch ([AVCaptureDevice authorizationStatusForMediaType:media]) {
		case AVAuthorizationStatusAuthorized:
			return @"granted";
		case AVAuthorizationStatusNotDetermined:
			return @"prompt";
		default:
			return @"denied";
	}
}

- (void)request:(NSInteger)request name:(NSString *)name {
	void (^answer)(void) = ^{
		dispatch_async(dispatch_get_main_queue(), ^{ self->_report(@{ @"id" : @(request), @"state" : [self query:name] }); });
	};
	AVMediaType media = mediaOf(name);
	if (media) {
		[AVCaptureDevice requestAccessForMediaType:media completionHandler:^(BOOL) { answer(); }];
	} else if ([name isEqualToString:@"notifications"]) {
		UNAuthorizationOptions options = UNAuthorizationOptionAlert | UNAuthorizationOptionSound | UNAuthorizationOptionBadge;
		[UNUserNotificationCenter.currentNotificationCenter requestAuthorizationWithOptions:options completionHandler:^(BOOL, NSError *) {
			[self refreshThen:answer];
		}];
	} else {
		answer();
	}
}

- (void)refresh {
	[self refreshThen:^{}];
}

- (void)refreshThen:(void (^)(void))done {
	[UNUserNotificationCenter.currentNotificationCenter getNotificationSettingsWithCompletionHandler:^(UNNotificationSettings *settings) {
		NSString *state = settings.authorizationStatus == UNAuthorizationStatusNotDetermined ? @"prompt"
				: settings.authorizationStatus == UNAuthorizationStatusDenied				 ? @"denied"
																							 : @"granted";
		dispatch_async(dispatch_get_main_queue(), ^{
			self->_notifications = state;
			done();
		});
	}];
}

- (void)openSettings {
	[UIApplication.sharedApplication openURL:[NSURL URLWithString:UIApplicationOpenSettingsURLString] options:@{} completionHandler:nil];
}

@end
