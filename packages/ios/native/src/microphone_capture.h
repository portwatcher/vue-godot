#import "support.h"

@class VGIAudioSession;

/**
 * The microphone as 16-bit mono blocks. The realtime thread of iOS only copies
 * its samples; a queue converts them and cuts them into blocks. To open and
 * close the microphone takes some tenths of a second, so another queue does it.
 */
@interface VGIMicrophoneCapture : NSObject

@property(nonatomic, readonly) NSInteger request;
/** `{ blocks, signal, levels, muted }`: who wants the sound. */
@property(atomic, copy) NSDictionary *outputs;

/** `blocks` runs when a block waits for -take, `signal` gets each block. All callbacks come on a queue. */
- (instancetype)initWithRequest:(NSInteger)request
						options:(NSDictionary *)options
						session:(VGIAudioSession *)session
						 blocks:(void (^)(void))blocks
						 signal:(void (^)(NSData *pcm, NSInteger sampleRate))signal
						  level:(VGIReport)level
						 report:(VGIReport)report;

- (void)start;
/** `stopped` is the app's own wish. The last blocks can still come. */
- (void)stop:(NSString *)reason;

/** The waiting blocks, oldest first. */
- (NSArray<NSDictionary *> *)take;

@end
