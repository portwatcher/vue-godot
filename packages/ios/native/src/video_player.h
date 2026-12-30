#import "support.h"

/**
 * One video of a page. AVPlayer decodes it, and Godot draws the memory of the decoder: the processor copies no picture.
 * Main thread only, which is also Godot's.
 */
@interface VGIVideoPlayer : NSObject

/** `{ url, preload }`; `frame` runs when a picture waits. */
- (instancetype)initWithOptions:(NSDictionary *)options frame:(void (^)(void))frame report:(VGIReport)report;

- (void)play;
- (void)pause;
- (void)seek:(NSInteger)ms;
/** Thousandths. */
- (void)setVolume:(NSInteger)volume rate:(NSInteger)rate;
/** The app is not on the screen any more. */
- (void)pauseBySystem;
- (void)close;

- (NSInteger)position;
/** From and to, in milliseconds, one after the other. */
- (NSArray<NSNumber *> *)buffered;
/** The picture as a texture of the current graphics context, with its place in it; empty when Godot has the newest one. */
- (NSDictionary *)take;

@end
