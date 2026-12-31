// The Compatibility renderer of Godot draws with OpenGL ES.
#define GLES_SILENCE_DEPRECATION
#define COREVIDEO_SILENCE_GL_DEPRECATION

#import "video_player.h"

#import <AVFoundation/AVFoundation.h>
#import <CoreVideo/CoreVideo.h>
#import <OpenGLES/ES3/gl.h>
#import <OpenGLES/ES3/glext.h>
#import <QuartzCore/QuartzCore.h>

namespace {

/** Seconds that are loaded before a video plays, and while it does. */
const NSTimeInterval kShortBuffer = 2;
const NSTimeInterval kLongBuffer = 20;

// HTMLMediaElement.readyState
const NSInteger kMetadata = 1;
const NSInteger kCurrentData = 2;
const NSInteger kEnoughData = 4;

NSArray<NSString *> *const kItemKeys = @[ @"status", @"duration", @"presentationSize", @"loadedTimeRanges", @"playbackLikelyToKeepUp", @"playbackBufferFull" ];
void *const kItemContext = (void *)&kItemContext;
void *const kPlayerContext = (void *)&kPlayerContext;

NSInteger ms_of(CMTime time) {
	return CMTIME_IS_NUMERIC(time) ? (NSInteger)llround(CMTimeGetSeconds(time) * 1000) : 0;
}

NSString *reason_of(NSError *error) {
	for (NSError *cause = error; cause; cause = cause.userInfo[NSUnderlyingErrorKey]) {
		if ([cause.domain isEqualToString:NSURLErrorDomain]) {
			return @"network";
		}
	}
	if ([error.domain isEqualToString:AVFoundationErrorDomain]) {
		switch (error.code) {
			case AVErrorFileFormatNotRecognized:
			case AVErrorDecoderNotFound:
			case AVErrorContentIsNotAuthorized:
			case AVErrorIncompatibleAsset:
				return @"unsupported";
			case AVErrorServerIncorrectlyConfigured:
			case AVErrorContentIsUnavailable:
				return @"network";
		}
	}
	return @"decode";
}

} // namespace

/** A display link keeps its target alive, so this one stands between. */
@interface VGIVideoTicks : NSObject
@property(nonatomic, weak) VGIVideoPlayer *player;
@end

@interface VGIVideoPlayer ()
- (void)look;
@end

@implementation VGIVideoTicks
- (void)tick:(CADisplayLink *)link {
	[self.player look];
}
@end

@implementation VGIVideoPlayer {
	void (^_onFrame)(void);
	VGIReport _onEvent;
	AVPlayer *_player;
	AVPlayerItem *_item;
	AVPlayerItemVideoOutput *_output;
	CADisplayLink *_link;
	VGIEvent *_said;

	BOOL _plays;
	BOOL _closed;
	BOOL _failed;
	float _rate;
	NSInteger _seeks;
	/** A stopped video has one more picture to show: the first one, or the one of a seek. */
	BOOL _wantsPicture;
	BOOL _hasPicture;
	/** The item time of a picture that Godot did not take yet. */
	CMTime _waiting;

	CVOpenGLESTextureCacheRef _cache;
	/** The one on the screen, and the one before: the graphics chip can still read it. */
	CVOpenGLESTextureRef _shown;
	CVOpenGLESTextureRef _old;
#if TARGET_OS_SIMULATOR
	GLuint _copy;
#endif
}

- (instancetype)initWithOptions:(NSDictionary *)options frame:(void (^)(void))frame report:(VGIReport)report {
	if (!(self = [super init])) {
		return nil;
	}
	_onFrame = [frame copy];
	_onEvent = [report copy];
	_rate = 1;
	_waiting = kCMTimeInvalid;
	_wantsPicture = YES;
	NSString *address = options[@"url"];
	NSURL *url = [address hasPrefix:@"/"] ? [NSURL fileURLWithPath:address] : [NSURL URLWithString:address];
	if (!url) {
		[self fail:@"unsupported" message:@"This is no address."];
		return self;
	}
	_item = [AVPlayerItem playerItemWithURL:url];
	_item.preferredForwardBufferDuration = [options[@"preload"] isEqualToString:@"metadata"] ? kShortBuffer : kLongBuffer;
	_item.audioTimePitchAlgorithm = AVAudioTimePitchAlgorithmTimeDomain;
	_output = [[AVPlayerItemVideoOutput alloc] initWithPixelBufferAttributes:@{
		(id)kCVPixelBufferPixelFormatTypeKey : @(kCVPixelFormatType_32BGRA),
		(id)kCVPixelBufferOpenGLESCompatibilityKey : @YES,
		(id)kCVPixelBufferIOSurfacePropertiesKey : @{},
	}];
	[_item addOutput:_output];
	_player = [AVPlayer playerWithPlayerItem:_item];
	_player.actionAtItemEnd = AVPlayerActionAtItemEndPause;
	for (NSString *key in kItemKeys) {
		[_item addObserver:self forKeyPath:key options:0 context:kItemContext];
	}
	[_player addObserver:self forKeyPath:@"timeControlStatus" options:0 context:kPlayerContext];
	NSNotificationCenter *center = NSNotificationCenter.defaultCenter;
	[center addObserver:self selector:@selector(ended:) name:AVPlayerItemDidPlayToEndTimeNotification object:_item];
	[center addObserver:self selector:@selector(broke:) name:AVPlayerItemFailedToPlayToEndTimeNotification object:_item];
	VGIVideoTicks *ticks = [VGIVideoTicks new];
	ticks.player = self;
	_link = [CADisplayLink displayLinkWithTarget:ticks selector:@selector(tick:)];
	[_link addToRunLoop:NSRunLoop.mainRunLoop forMode:NSRunLoopCommonModes];
	return self;
}

- (void)dealloc {
	[self close];
}

- (void)close {
	if (_closed) {
		return;
	}
	_closed = YES;
	[_link invalidate];
	[NSNotificationCenter.defaultCenter removeObserver:self];
	if (_item) {
		for (NSString *key in kItemKeys) {
			[_item removeObserver:self forKeyPath:key context:kItemContext];
		}
		[_player removeObserver:self forKeyPath:@"timeControlStatus" context:kPlayerContext];
	}
	[_player pause];
	[_player replaceCurrentItemWithPlayerItem:nil];
	if (_shown) {
		CFRelease(_shown);
	}
	if (_old) {
		CFRelease(_old);
	}
	if (_cache) {
		CFRelease(_cache);
	}
	_shown = _old = nullptr;
	_cache = nullptr;
#if TARGET_OS_SIMULATOR
	if (_copy && EAGLContext.currentContext) {
		glDeleteTextures(1, &_copy);
	}
	_copy = 0;
#endif
}

// MARK: What the page wants

- (void)play {
	_plays = YES;
	_item.preferredForwardBufferDuration = kLongBuffer;
	_player.rate = _rate;
	_link.paused = NO;
}

- (void)pause {
	_plays = NO;
	[_player pause];
}

- (void)pauseBySystem {
	if (_plays) {
		[self pause];
		_onEvent(@{ @"what" : @"paused" });
	}
}

- (void)seek:(NSInteger)ms {
	const NSInteger seek = ++_seeks;
	__weak VGIVideoPlayer *weak = self;
	[_player seekToTime:CMTimeMake(ms, 1000) toleranceBefore:kCMTimeZero toleranceAfter:kCMTimeZero completionHandler:^(BOOL) {
		dispatch_async(dispatch_get_main_queue(), ^{
			VGIVideoPlayer *player = weak;
			// A newer seek ends this one, and has its own answer.
			if (!player || player->_closed || player->_seeks != seek) {
				return;
			}
			player->_wantsPicture = YES;
			player->_link.paused = NO;
			player->_onEvent(@{ @"what" : @"seeked", @"to" : @(ms) });
		});
	}];
}

- (void)setVolume:(NSInteger)volume rate:(NSInteger)rate {
	_player.volume = volume / 1000.0f;
	_player.muted = volume == 0;
	_rate = rate / 1000.0f;
	if (_plays) {
		_player.rate = _rate;
	}
}

- (NSInteger)position {
	return ms_of(_player.currentTime);
}

- (NSArray<NSNumber *> *)buffered {
	NSMutableArray<NSNumber *> *spans = [NSMutableArray new];
	for (NSValue *value in _item.loadedTimeRanges) {
		const CMTimeRange range = value.CMTimeRangeValue;
		[spans addObject:@(ms_of(range.start))];
		[spans addObject:@(ms_of(CMTimeRangeGetEnd(range)))];
	}
	return spans;
}

// MARK: What the player says

- (void)observeValueForKeyPath:(NSString *)path ofObject:(id)object change:(NSDictionary *)change context:(void *)context {
	if (context != kItemContext && context != kPlayerContext) {
		[super observeValueForKeyPath:path ofObject:object change:change context:context];
		return;
	}
	const BOOL isPlayer = context == kPlayerContext;
	__weak VGIVideoPlayer *weak = self;
	// The values can change on any thread.
	dispatch_async(dispatch_get_main_queue(), ^{
		VGIVideoPlayer *player = weak;
		if (!player || player->_closed) {
			return;
		}
		if (isPlayer) {
			[player followSystem];
		}
		[player say];
	});
}

/** A call or headphones that come out stop the player by themselves. */
- (void)followSystem {
	const BOOL atEnd = CMTIME_IS_NUMERIC(_item.duration) && ms_of(_item.duration) - [self position] < 100;
	if (_plays && _player.timeControlStatus == AVPlayerTimeControlStatusPaused && !atEnd) {
		[self pauseBySystem];
	}
}

- (void)say {
	if (_item.status == AVPlayerItemStatusFailed) {
		[self fail:reason_of(_item.error) message:_item.error.localizedDescription ?: @""];
		return;
	}
	if (_item.status != AVPlayerItemStatusReadyToPlay) {
		return;
	}
	const CGSize size = _item.presentationSize;
	const BOOL goesOn = _item.playbackLikelyToKeepUp || _item.playbackBufferFull;
	AVPlayerItemAccessLogEvent *log = _item.accessLog.events.lastObject;
	const NSInteger loaded = [self buffered].lastObject.integerValue / 1000;
	VGIEvent *state = @{
		@"what" : @"state",
		@"width" : @((NSInteger)llround(size.width)),
		@"height" : @((NSInteger)llround(size.height)),
		@"duration" : @(CMTIME_IS_NUMERIC(_item.duration) ? ms_of(_item.duration) : -1),
		@"readyState" : @(goesOn ? kEnoughData : _hasPicture ? kCurrentData : kMetadata),
		// Only a video from the network has a log.
		@"dropped" : @(MAX(0, log.numberOfDroppedVideoFrames)),
		@"buffered" : @(loaded),
	};
	if (![state isEqual:_said]) {
		_said = state;
		_onEvent(state);
	}
}

- (void)ended:(NSNotification *)notification {
	dispatch_async(dispatch_get_main_queue(), ^{
		if (!self->_closed && self->_plays) {
			self->_plays = NO;
			self->_onEvent(@{ @"what" : @"ended" });
		}
	});
}

- (void)broke:(NSNotification *)notification {
	NSError *error = notification.userInfo[AVPlayerItemFailedToPlayToEndTimeErrorKey];
	dispatch_async(dispatch_get_main_queue(), ^{ [self fail:reason_of(error) message:error.localizedDescription ?: @""]; });
}

- (void)fail:(NSString *)reason message:(NSString *)message {
	if (_closed || _failed) {
		return;
	}
	_failed = YES;
	_plays = NO;
	_onEvent(@{ @"what" : @"failed", @"reason" : reason, @"error" : message });
}

// MARK: Pictures

/** Once for each picture of the screen. */
- (void)look {
	const CMTime time = [_output itemTimeForHostTime:CACurrentMediaTime()];
	const CMTime now = CMTIME_IS_NUMERIC(time) && _plays ? time : _player.currentTime;
	if ([_output hasNewPixelBufferForItemTime:now]) {
		_waiting = now;
		_wantsPicture = NO;
		_onFrame();
	} else if (!_plays && !_wantsPicture) {
		_link.paused = YES;
	}
}

/** Where the picture lies in the memory of the decoder: a phone films on its side and only notes the turn. */
- (NSDictionary *)placeOf:(CGSize)stored {
	AVAssetTrack *track = [_item.asset tracksWithMediaType:AVMediaTypeVideo].firstObject;
	const CGAffineTransform turn = track ? track.preferredTransform : CGAffineTransformIdentity;
	const CGRect box = CGRectApplyAffineTransform(CGRectMake(0, 0, stored.width, stored.height), turn);
	const CGAffineTransform back = CGAffineTransformInvert(turn);
	const CGPoint start = CGPointApplyAffineTransform(box.origin, back);
	return @{
		@"width" : @((NSInteger)llround(box.size.width)),
		@"height" : @((NSInteger)llround(box.size.height)),
		@"x" : @(start.x / stored.width),
		@"y" : @(start.y / stored.height),
		@"a" : @(back.a * box.size.width / stored.width),
		@"b" : @(back.c * box.size.height / stored.width),
		@"c" : @(back.b * box.size.width / stored.height),
		@"d" : @(back.d * box.size.height / stored.height),
	};
}

#if TARGET_OS_SIMULATOR

/** The simulator cannot share the memory of the decoder with OpenGL (`kCVReturnPixelBufferNotOpenGLCompatible`). */
- (GLuint)textureOf:(CVPixelBufferRef)pixels width:(GLsizei)width height:(GLsizei)height context:(EAGLContext *)context {
	if (!_copy) {
		glGenTextures(1, &_copy);
	}
	GLint row = 0;
	glGetIntegerv(GL_UNPACK_ROW_LENGTH, &row);
	CVPixelBufferLockBaseAddress(pixels, kCVPixelBufferLock_ReadOnly);
	glBindTexture(GL_TEXTURE_2D, _copy);
	glPixelStorei(GL_UNPACK_ROW_LENGTH, (GLint)(CVPixelBufferGetBytesPerRow(pixels) / 4));
	glTexImage2D(GL_TEXTURE_2D, 0, GL_RGBA, width, height, 0, GL_BGRA_EXT, GL_UNSIGNED_BYTE, CVPixelBufferGetBaseAddress(pixels));
	glPixelStorei(GL_UNPACK_ROW_LENGTH, row);
	CVPixelBufferUnlockBaseAddress(pixels, kCVPixelBufferLock_ReadOnly);
	return _copy;
}

#else

- (GLuint)textureOf:(CVPixelBufferRef)pixels width:(GLsizei)width height:(GLsizei)height context:(EAGLContext *)context {
	if (!_cache) {
		CVOpenGLESTextureCacheCreate(kCFAllocatorDefault, nullptr, context, nullptr, &_cache);
	}
	CVOpenGLESTextureRef texture = nullptr;
	if (_cache) {
		CVOpenGLESTextureCacheCreateTextureFromImage(kCFAllocatorDefault, _cache, pixels, nullptr, GL_TEXTURE_2D, GL_RGBA, width, height, GL_BGRA_EXT, GL_UNSIGNED_BYTE, 0, &texture);
	}
	if (!texture) {
		return 0;
	}
	if (_old) {
		CFRelease(_old);
	}
	_old = _shown;
	_shown = texture;
	CVOpenGLESTextureCacheFlush(_cache, 0);
	return CVOpenGLESTextureGetName(texture);
}

#endif

- (NSDictionary *)take {
	EAGLContext *context = EAGLContext.currentContext;
	if (_closed || !context || CMTIME_IS_INVALID(_waiting)) {
		return @{};
	}
	CVPixelBufferRef pixels = [_output copyPixelBufferForItemTime:_waiting itemTimeForDisplay:nil];
	_waiting = kCMTimeInvalid;
	if (!pixels) {
		return @{};
	}
	const size_t width = CVPixelBufferGetWidth(pixels);
	const size_t height = CVPixelBufferGetHeight(pixels);
	GLint bound = 0;
	glGetIntegerv(GL_TEXTURE_BINDING_2D, &bound);
	const GLuint name = [self textureOf:pixels width:(GLsizei)width height:(GLsizei)height context:context];
	// The texture holds the memory now.
	CVPixelBufferRelease(pixels);
	if (!name) {
		return @{};
	}
	glBindTexture(GL_TEXTURE_2D, name);
	glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_LINEAR);
	glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_LINEAR);
	glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_S, GL_CLAMP_TO_EDGE);
	glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_T, GL_CLAMP_TO_EDGE);
	glBindTexture(GL_TEXTURE_2D, (GLuint)bound);
	if (!_hasPicture) {
		_hasPicture = YES;
		[self say];
	}
	NSMutableDictionary *frame = [[self placeOf:CGSizeMake(width, height)] mutableCopy];
	frame[@"handle"] = @(name);
	// The picture in memory and the one on the screen can differ in size.
	const CGSize size = _item.presentationSize;
	if (size.width > 0 && size.height > 0) {
		frame[@"width"] = @((NSInteger)llround(size.width));
		frame[@"height"] = @((NSInteger)llround(size.height));
	}
	return frame;
}

@end
