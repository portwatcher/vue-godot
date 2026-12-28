#import "support.h"

/** Permissions that iOS asks the user for: `camera`, `microphone`, `notifications`. */
@interface VGIPermissions : NSObject

- (instancetype)initWithReport:(VGIReport)report;

/** `granted`, `denied`, `prompt` or `unknown`. "denied" means that iOS will not ask again. */
- (NSString *)query:(NSString *)name;
- (void)request:(NSInteger)request name:(NSString *)name;
- (void)openSettings;
/** The user can come back from the settings. */
- (void)refresh;

@end
