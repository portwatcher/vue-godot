#import "support.h"

/**
 * Files between the app and the phone: pick, save, share. No permission is
 * needed, the user chooses in screens of iOS.
 *
 * Picked files are copied into the app's cache folder off the main thread, so
 * a large file never goes through JavaScript. The copies live until the next
 * start of the app. One request at a time.
 */
@interface VGIFileExchange : NSObject

/** `report` gets the answer of each request, `{ id, ok, … }`, on any thread. */
- (instancetype)initWithReport:(VGIReport)report;

/** `{ accept, multiple, maxBytes, source }` */
- (void)pick:(NSInteger)request options:(NSDictionary *)options;
/** `{ path, name, type }`: the user chooses the folder. */
- (void)save:(NSInteger)request options:(NSDictionary *)options;
/** `{ title, text, files }`; answers when the sheet is closed. */
- (void)share:(NSInteger)request options:(NSDictionary *)options;

@end
