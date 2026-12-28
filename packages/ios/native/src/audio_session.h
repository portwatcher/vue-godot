#import "support.h"

/**
 * The one audio session of the app, for Godot's sound, the audio focus and the
 * microphone. Without a focus and a capture it stays as the project set it
 * (audio/general/ios/session_category). Any thread.
 */
@interface VGIAudioSession : NSObject

- (instancetype)initWithFocus:(VGIReport)focus route:(VGIReport)route;

/** NO when iOS refuses, for example during a call. */
- (BOOL)requestFocus:(NSInteger)focus mayDuck:(BOOL)mayDuck;
- (void)releaseFocus:(NSInteger)focus;

/** Opens the session for recording. */
- (BOOL)beginCapture:(BOOL)voice error:(NSError **)error;
- (void)endCapture;

/** `speaker`, `earpiece`, `wired`, `bluetooth` or `other`. */
- (NSString *)output;
/** `[{ id, name }]`, the one that iOS takes first is the first. */
- (NSArray<NSDictionary *> *)microphones;
- (void)watchRoute:(BOOL)on;

@end
