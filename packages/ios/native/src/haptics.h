#import "support.h"

/** Short vibrations. They follow the user's setting of iOS. */
@interface VGIHaptics : NSObject

/** `tick`, `click`, `heavy`, `confirm`, `reject` or `long-press`. NO on a device that cannot vibrate. */
- (BOOL)play:(NSString *)kind;

@end
