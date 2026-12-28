#import "support.h"

/** Notifications of the app itself; there is no remote push. */
@interface VGINotifications : NSObject

/** `opened` gets the address of a notification that the user pressed. */
- (instancetype)initWithOpened:(void (^)(NSString *url))opened;

/** `{ id, title, body, openUrl }` */
- (void)show:(NSDictionary *)options;
- (void)cancel:(NSString *)identifier;

@end
