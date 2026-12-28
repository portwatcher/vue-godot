#import "support.h"

/**
 * The link the app was started with, and links that arrive later. A link is
 * passed on as it is. It can hold a sign-in code, so it is never logged.
 */
@interface VGIAppLinks : NSObject

/**
 * Call it while the library loads: that is before iOS connects the window and
 * gives the first link. `later` gets each link after it.
 */
- (instancetype)initWithLater:(void (^)(NSString *url))later;

/** The link of the start, once; empty without one. */
- (NSString *)takeInitial;

@end
