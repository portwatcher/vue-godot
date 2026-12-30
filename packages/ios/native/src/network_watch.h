#import "support.h"

/** The network of the phone. */
@interface VGINetworkWatch : NSObject

- (instancetype)initWithReport:(VGIReport)report;

/** `{ online, validated, metered, network }` */
- (VGIEvent *)read;
- (void)watch:(BOOL)on;

@end
