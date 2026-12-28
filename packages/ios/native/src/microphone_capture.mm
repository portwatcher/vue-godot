#import "microphone_capture.h"

#import "audio_session.h"
#import "sample_ring.h"

#import <AVFoundation/AVFoundation.h>

#include <memory>

/** What the queue converts at a time. */
static const AVAudioFrameCount kChunk = 4096;

@implementation VGIMicrophoneCapture {
	double _sampleRate;
	NSUInteger _blockBytes;
	NSUInteger _maxBlocks;
	BOOL _voice;
	VGIAudioSession *_session;
	void (^_onBlocks)(void);
	void (^_onSignal)(NSData *, NSInteger);
	VGIReport _onLevel;
	VGIReport _onEvent;

	// The control queue's.
	AVAudioEngine *_engine;
	BOOL _ended;

	// The sample queue's.
	dispatch_queue_t _queue;
	NSMutableData *_partial;

	// Under @synchronized(self).
	NSMutableArray<NSDictionary *> *_waiting;
	NSInteger _lost;
}

- (instancetype)initWithRequest:(NSInteger)request
						options:(NSDictionary *)options
						session:(VGIAudioSession *)session
						 blocks:(void (^)(void))blocks
						 signal:(void (^)(NSData *, NSInteger))signal
						  level:(VGIReport)level
						 report:(VGIReport)report {
	if ((self = [super init])) {
		NSInteger blockMs = MAX(1, [options[@"blockMs"] integerValue]);
		_request = request;
		_sampleRate = [options[@"sampleRate"] doubleValue];
		_blockBytes = MAX(1, (NSUInteger)(_sampleRate * blockMs / 1000)) * 2;
		_maxBlocks = MAX(2, [options[@"maxQueueMs"] integerValue] / blockMs);
		_voice = [options[@"voiceProcessing"] boolValue];
		_outputs = options[@"outputs"];
		_session = session;
		_onBlocks = [blocks copy];
		_onSignal = [signal copy];
		_onLevel = [level copy];
		_onEvent = [report copy];
		_queue = dispatch_queue_create("org.vuegodot.microphone", dispatch_queue_attr_make_with_qos_class(DISPATCH_QUEUE_SERIAL, QOS_CLASS_USER_INTERACTIVE, 0));
		_partial = [NSMutableData new];
		_waiting = [NSMutableArray new];
	}
	return self;
}

/** One for all captures: the end of one comes before the start of the next. */
static void onControl(void (^work)(void)) {
	static dispatch_queue_t queue = dispatch_queue_create("org.vuegodot.microphone.control", dispatch_queue_attr_make_with_qos_class(DISPATCH_QUEUE_SERIAL, QOS_CLASS_USER_INITIATED, 0));
	dispatch_async(queue, work);
}

- (void)start {
	onControl(^{ [self startNow]; });
}

- (void)startNow {
	NSError *error = nil;
	if (_ended) {
		return;
	}
	if (![_session beginCapture:_voice error:&error] || ![self startEngine:&error]) {
		[self end:@"failed" error:error.localizedDescription ?: @"The microphone is in use or not available."];
		return;
	}
	NSNotificationCenter *center = NSNotificationCenter.defaultCenter;
	[center addObserver:self selector:@selector(interrupted:) name:AVAudioSessionInterruptionNotification object:nil];
	[center addObserver:self selector:@selector(servicesLost) name:AVAudioSessionMediaServicesWereResetNotification object:nil];
	_onEvent(@{ @"id" : @(_request), @"state" : @"started", @"echoCancellation" : @(_voice), @"noiseSuppression" : @(_voice) });
}

- (BOOL)startEngine:(NSError **)error {
	AVAudioEngine *engine = [AVAudioEngine new];
	AVAudioInputNode *input = engine.inputNode;
	if (_voice) {
		if (![input setVoiceProcessingEnabled:YES error:error]) {
			return NO;
		}
		if (@available(iOS 17.0, *)) {
			// Godot's sound is "other audio" for this unit, which would make the voice of the app quiet.
			AVAudioVoiceProcessingOtherAudioDuckingConfiguration ducking = {};
			ducking.enableAdvancedDucking = NO;
			ducking.duckingLevel = AVAudioVoiceProcessingOtherAudioDuckingLevelMin;
			input.voiceProcessingOtherAudioDuckingConfiguration = ducking;
		}
	}
	AVAudioFormat *format = [input outputFormatForBus:0];
	if (format.sampleRate <= 0 || format.channelCount == 0) {
		*error = nil;
		return NO;
	}
	AVAudioFormat *mono = [[AVAudioFormat alloc] initStandardFormatWithSampleRate:format.sampleRate channels:1];
	AVAudioFormat *wanted = [[AVAudioFormat alloc] initWithCommonFormat:AVAudioPCMFormatInt16 sampleRate:_sampleRate channels:1 interleaved:YES];
	AVAudioConverter *converter = [[AVAudioConverter alloc] initFromFormat:mono toFormat:wanted];
	auto ring = std::make_shared<vgi::SampleRing>((size_t)format.sampleRate);
	dispatch_queue_t queue = _queue;
	dispatch_semaphore_t reads = dispatch_semaphore_create(1);
	__weak VGIMicrophoneCapture *weakSelf = self;
	void (^convert)(void) = ^{
		dispatch_semaphore_signal(reads);
		[weakSelf convert:ring.get() format:mono with:converter];
	};
	// The first channel; the others of the voice processing are its raw inputs.
	AVAudioSinkNode *sink = [[AVAudioSinkNode alloc] initWithReceiverBlock:^OSStatus(const AudioTimeStamp *, AVAudioFrameCount frames, const AudioBufferList *data) {
		ring->write(static_cast<const float *>(data->mBuffers[0].mData), frames);
		// One read waits at most: it takes all that is there.
		if (dispatch_semaphore_wait(reads, DISPATCH_TIME_NOW) == 0) {
			dispatch_async(queue, convert);
		}
		return noErr;
	}];
	[engine attachNode:sink];
	[engine connect:input to:sink format:format];
	[engine prepare];
	if (![engine startAndReturnError:error]) {
		return NO;
	}
	_engine = engine;
	[NSNotificationCenter.defaultCenter addObserver:self selector:@selector(formatChanged:) name:AVAudioEngineConfigurationChangeNotification object:engine];
	return YES;
}

- (void)stopEngine {
	[NSNotificationCenter.defaultCenter removeObserver:self name:AVAudioEngineConfigurationChangeNotification object:_engine];
	[_engine stop];
	_engine = nil;
}

/** A headset came or went: iOS has stopped the engine, and the microphone has another sample rate. */
- (void)formatChanged:(NSNotification *)notification {
	onControl(^{
		if (self->_ended || notification.object != self->_engine) {
			return;
		}
		[self stopEngine];
		NSError *error = nil;
		if (![self startEngine:&error]) {
			[self end:@"device-lost" error:error.localizedDescription ?: @""];
		}
	});
}

- (void)interrupted:(NSNotification *)notification {
	if ([notification.userInfo[AVAudioSessionInterruptionTypeKey] unsignedIntegerValue] == AVAudioSessionInterruptionTypeBegan) {
		onControl(^{ [self end:@"interrupted" error:@""]; });
	}
}

- (void)servicesLost {
	onControl(^{ [self end:@"device-lost" error:@""]; });
}

// MARK: On the sample queue

- (void)convert:(vgi::SampleRing *)ring format:(AVAudioFormat *)format with:(AVAudioConverter *)converter {
	while (true) {
		AVAudioPCMBuffer *input = [[AVAudioPCMBuffer alloc] initWithPCMFormat:format frameCapacity:kChunk];
		input.frameLength = (AVAudioFrameCount)ring->read(input.floatChannelData[0], kChunk);
		if (input.frameLength == 0) {
			return;
		}
		AVAudioFrameCount most = (AVAudioFrameCount)ceil(input.frameLength * _sampleRate / format.sampleRate) + 32;
		AVAudioPCMBuffer *output = [[AVAudioPCMBuffer alloc] initWithPCMFormat:converter.outputFormat frameCapacity:most];
		__block BOOL given = NO;
		[converter convertToBuffer:output error:nil withInputFromBlock:^AVAudioBuffer *(AVAudioPacketCount, AVAudioConverterInputStatus *status) {
			*status = given ? AVAudioConverterInputStatus_NoDataNow : AVAudioConverterInputStatus_HaveData;
			AVAudioBuffer *next = given ? nil : input;
			given = YES;
			return next;
		}];
		[_partial appendBytes:output.int16ChannelData[0] length:output.frameLength * 2];
		while (_partial.length >= _blockBytes) {
			NSData *block = [_partial subdataWithRange:NSMakeRange(0, _blockBytes)];
			[_partial replaceBytesInRange:NSMakeRange(0, _blockBytes) withBytes:nullptr length:0];
			[self deliver:block];
		}
	}
}

- (void)deliver:(NSData *)recorded {
	NSDictionary *wanted = self.outputs;
	NSData *block = [wanted[@"muted"] boolValue] ? [NSMutableData dataWithLength:recorded.length] : recorded;
	if ([wanted[@"signal"] boolValue]) {
		_onSignal(block, (NSInteger)_sampleRate);
	}
	double squares = 0;
	double peak = 0;
	const int16_t *samples = static_cast<const int16_t *>(block.bytes);
	NSUInteger count = block.length / 2;
	for (NSUInteger index = 0; index < count; index++) {
		double sample = samples[index] / 32768.0;
		squares += sample * sample;
		peak = MAX(peak, fabs(sample));
	}
	NSNumber *rms = @(sqrt(squares / count));
	if ([wanted[@"levels"] boolValue]) {
		_onLevel(@{ @"id" : @(_request), @"rms" : rms, @"peak" : @(peak) });
	}
	if (![wanted[@"blocks"] boolValue]) {
		return;
	}
	@synchronized(self) {
		if (_waiting.count >= _maxBlocks) {
			// The next one that stays says how many were lost before it.
			_lost += 1 + [_waiting.firstObject[@"droppedBefore"] integerValue];
			[_waiting removeObjectAtIndex:0];
		}
		[_waiting addObject:@{ @"pcm" : block, @"rms" : rms, @"peak" : @(peak), @"droppedBefore" : @0 }];
	}
	_onBlocks();
}

- (NSArray<NSDictionary *> *)take {
	@synchronized(self) {
		NSMutableArray *taken = _waiting;
		_waiting = [NSMutableArray new];
		if (taken.count > 0 && _lost > 0) {
			NSMutableDictionary *first = [taken[0] mutableCopy];
			first[@"droppedBefore"] = @(_lost);
			taken[0] = first;
			_lost = 0;
		}
		return taken;
	}
}

// MARK: End

- (void)stop:(NSString *)reason {
	onControl(^{ [self end:reason error:@""]; });
}

- (void)end:(NSString *)reason error:(NSString *)error {
	if (_ended) {
		return;
	}
	_ended = YES;
	[self stopEngine];
	[NSNotificationCenter.defaultCenter removeObserver:self];
	[_session endCapture];
	VGIEvent *event = @{ @"id" : @(_request), @"state" : @"ended", @"reason" : reason, @"error" : error };
	// After the blocks that the sample queue still has.
	VGIReport report = _onEvent;
	dispatch_async(_queue, ^{ report(event); });
}

@end
