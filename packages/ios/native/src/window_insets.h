#import "support.h"

/** Safe area, status bar and keyboard, in window pixels. */
@interface VGIWindowInsets : NSObject

/** `report` gets the values of -read after each change. */
- (instancetype)initWithReport:(VGIReport)report;

- (VGIEvent *)read;

/** `light` or `dark`: the look of the content behind the status bar, which gets the opposite text. */
- (void)setBars:(NSString *)style;

@end
