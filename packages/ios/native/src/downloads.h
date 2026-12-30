#import "support.h"

/**
 * Files that iOS loads by itself, also while the app is in the background or
 * gone. A download has the key of the app as its name, so that a new start of
 * the app finds it again.
 */
@interface VGIDownloads : NSObject

- (instancetype)initWithProgress:(VGIReport)progress report:(VGIReport)report;

/** `{ url, key, path }` */
- (void)start:(NSInteger)request options:(NSDictionary *)options;
- (void)cancel:(NSInteger)request;

@end
