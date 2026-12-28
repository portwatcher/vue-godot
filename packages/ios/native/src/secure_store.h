#import "support.h"

/** Small secrets in the Keychain. They stay on this phone: no backup has them. */
@interface VGISecureStore : NSObject

/** `read`, `write` or `delete`. Gives `{ ok, found, value }` or `{ ok, reason, error }`. */
- (VGIEvent *)run:(NSString *)operation store:(NSString *)store item:(NSString *)item value:(NSString *)value;

@end
