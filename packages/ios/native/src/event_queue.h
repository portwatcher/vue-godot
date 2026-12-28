#import "support.h"

/**
 * Events waiting for JavaScript.
 *
 * iOS delivers events before the app's script runs (a cold start by a link)
 * and while Godot is paused (the app is in the background), so they are kept
 * here and JavaScript takes them when it can. The queue is bounded: when it is
 * full, the oldest event is dropped and counted. Replies to a request of
 * JavaScript are never dropped; there is one per request. Any thread can add.
 */
@interface VGIEventQueue : NSObject

/** `wake` runs once when the queue goes from read to unread, and not before the first -take. */
- (instancetype)initWithCapacity:(NSUInteger)capacity wake:(void (^)(void))wake;

- (void)add:(NSString *)type event:(VGIEvent *)event;
/** It replaces a waiting event of the same type. */
- (void)addLatest:(NSString *)type event:(VGIEvent *)event;
/** The answer to a request. */
- (void)addReply:(NSString *)type event:(VGIEvent *)event;

/** `{ events, dropped }`, the oldest event first; each one has its `type`. */
- (NSDictionary *)take;

@end
