#import "support.h"

/** Notifications of the app itself, and the ones of a server. */
@interface VGINotifications : NSObject

/**
 * `opened` gets the address of a notification that the user pressed. For one of
 * a server `pushOpened` gets `{ message }`, and `pushed` when it comes while the
 * app is in front.
 */
- (instancetype)initWithOpened:(void (^)(NSString *url))opened pushed:(VGIReport)pushed pushOpened:(VGIReport)pushOpened;

/** `{ id, title, body, openUrl }` */
- (void)show:(NSDictionary *)options;
- (void)cancel:(NSString *)identifier;

@end
