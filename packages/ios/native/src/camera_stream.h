#import "support.h"

/**
 * The pictures of one camera, upright and not mirrored, for Godot to take one
 * by one. The next picture is made only after Godot took the last one, so an
 * app that is slow gets fewer pictures and not old ones.
 */
@interface VGICameraStream : NSObject

@property(nonatomic, readonly) NSInteger request;

/** `{ facing, width, height }`; `frame` runs when a picture waits. Both callbacks come on the camera's queue. */
- (instancetype)initWithRequest:(NSInteger)request options:(NSDictionary *)options frame:(void (^)(void))frame report:(VGIReport)report;

- (void)open;
/** `stopped` is the app's own wish. */
- (void)close:(NSString *)reason;

/** `{ width, height, rgba }`; empty when Godot has the newest picture already. */
- (NSDictionary *)take;
/** Averages of the shown picture, in rows from the top. */
- (NSData *)grey:(NSInteger)columns rows:(NSInteger)rows;
/** Always answers; without a picture the bytes are empty. The limit turns with the picture. */
- (void)jpeg:(NSInteger)longSide shortSide:(NSInteger)shortSide quality:(NSInteger)quality reply:(VGIReport)reply;

+ (VGIEvent *)noJpeg;

@end
