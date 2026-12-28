#import "support.h"

/** The swipe from the left edge, while JavaScript wants it. */
@interface VGIBackGesture : NSObject

/** `moves` gets the progress, of which only the last one counts; `ends` gets `back` or `cancel`. */
- (instancetype)initWithMoves:(VGIReport)moves ends:(VGIReport)ends;

- (void)setEnabled:(BOOL)enabled;

@end
