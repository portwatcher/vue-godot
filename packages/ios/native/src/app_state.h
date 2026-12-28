#import "support.h"

/** `active`, `inactive` or `background`. */
@interface VGIAppState : NSObject

@property(nonatomic, readonly) BOOL background;

/** `report` gets `{ state, at }`. */
- (instancetype)initWithReport:(VGIReport)report background:(void (^)(void))background active:(void (^)(void))active;
- (void)stop;

@end
