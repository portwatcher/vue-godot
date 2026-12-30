#import "support.h"

/** The address of this installation at Apple's push service. */
@interface VGIPushTokens : NSObject

/** `{ ok, service, token, environment }` or `{ ok, error }`, after each request. */
- (instancetype)initWithReport:(VGIReport)report;

/** Main thread only. */
- (void)request;

@end
