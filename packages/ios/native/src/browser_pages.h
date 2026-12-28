#import "support.h"

/**
 * Web pages over the app. A page that comes back to the app with a link opens
 * in an ASWebAuthenticationSession: it has the cookies of Safari, and iOS
 * gives its link to this app only, also when another app has the same scheme.
 * Any other page opens in an SFSafariViewController.
 */
@interface VGIBrowserPages : NSObject

/** `report` gets `{ id, state, error }`; `link` gets the address that ended a page. */
- (instancetype)initWithReport:(VGIReport)report link:(void (^)(NSString *url))link;

/** `scheme` is empty for a page that does not come back. */
- (void)open:(NSInteger)page url:(NSString *)url color:(NSString *)color scheme:(NSString *)scheme;

@end
