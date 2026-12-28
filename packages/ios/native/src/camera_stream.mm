#import "camera_stream.h"

#import <AVFoundation/AVFoundation.h>
#import <Accelerate/Accelerate.h>

/** An upright picture, 4 bytes for a pixel. It does not change after its making. */
@interface VGIPicture : NSObject
@property(nonatomic) NSInteger width;
@property(nonatomic) NSInteger height;
@property(nonatomic) NSData *rgba;
@end

@implementation VGIPicture
@end

@interface VGICameraStream () <AVCaptureVideoDataOutputSampleBufferDelegate>
@end

@implementation VGICameraStream {
	BOOL _front;
	NSInteger _width;
	NSInteger _height;
	void (^_onFrame)(void);
	VGIReport _onEvent;

	// The queue's.
	dispatch_queue_t _queue;
	AVCaptureSession *_session;
	AVCaptureVideoDataOutput *_output;
	BOOL _hasOther;
	BOOL _opened;
	BOOL _ended;

	// Under @synchronized(self).
	VGIPicture *_newest;
	VGIPicture *_waiting;
	VGIPicture *_shown;
}

- (instancetype)initWithRequest:(NSInteger)request options:(NSDictionary *)options frame:(void (^)(void))frame report:(VGIReport)report {
	if ((self = [super init])) {
		_request = request;
		_front = [options[@"facing"] isEqualToString:@"user"];
		_width = [options[@"width"] integerValue];
		_height = [options[@"height"] integerValue];
		_onFrame = [frame copy];
		_onEvent = [report copy];
		_queue = dispatch_queue_create("org.vuegodot.camera", DISPATCH_QUEUE_SERIAL);
	}
	return self;
}

- (void)open {
	AVCaptureVideoOrientation orientation = [self orientation];
	dispatch_async(_queue, ^{ [self openNow:orientation]; });
	[NSNotificationCenter.defaultCenter addObserver:self selector:@selector(turned) name:UIDeviceOrientationDidChangeNotification object:nil];
}

/** The direction of the window. Main thread. */
- (AVCaptureVideoOrientation)orientation {
	switch (vgi::game().view.window.windowScene.interfaceOrientation) {
		case UIInterfaceOrientationLandscapeLeft:
			return AVCaptureVideoOrientationLandscapeLeft;
		case UIInterfaceOrientationLandscapeRight:
			return AVCaptureVideoOrientationLandscapeRight;
		case UIInterfaceOrientationPortraitUpsideDown:
			return AVCaptureVideoOrientationPortraitUpsideDown;
		default:
			return AVCaptureVideoOrientationPortrait;
	}
}

- (void)turned {
	// The window turns after the phone does.
	dispatch_after(dispatch_time(DISPATCH_TIME_NOW, NSEC_PER_SEC / 2), dispatch_get_main_queue(), ^{
		AVCaptureVideoOrientation orientation = [self orientation];
		dispatch_async(self->_queue, ^{ [self->_output connectionWithMediaType:AVMediaTypeVideo].videoOrientation = orientation; });
	});
}

// MARK: On the queue

static AVCaptureDevice *cameraAt(AVCaptureDevicePosition position) {
	return [AVCaptureDevice defaultDeviceWithDeviceType:AVCaptureDeviceTypeBuiltInWideAngleCamera mediaType:AVMediaTypeVideo position:position];
}

/** The smallest one that covers the wish in either direction, else the largest. */
- (AVCaptureSessionPreset)presetOf:(AVCaptureSession *)session {
	const struct {
		AVCaptureSessionPreset name;
		NSInteger longSide;
		NSInteger shortSide;
	} presets[] = {
		{ AVCaptureSessionPreset640x480, 640, 480 },
		{ AVCaptureSessionPreset1280x720, 1280, 720 },
		{ AVCaptureSessionPreset1920x1080, 1920, 1080 },
	};
	AVCaptureSessionPreset best = AVCaptureSessionPresetHigh;
	for (const auto &preset : presets) {
		if (![session canSetSessionPreset:preset.name]) {
			continue;
		}
		best = preset.name;
		if (preset.longSide >= MAX(_width, _height) && preset.shortSide >= MIN(_width, _height)) {
			break;
		}
	}
	return best;
}

- (void)openNow:(AVCaptureVideoOrientation)orientation {
	if (_ended) {
		return;
	}
	AVCaptureDevice *wanted = cameraAt(_front ? AVCaptureDevicePositionFront : AVCaptureDevicePositionBack);
	AVCaptureDevice *other = cameraAt(_front ? AVCaptureDevicePositionBack : AVCaptureDevicePositionFront);
	AVCaptureDevice *device = wanted ?: other;
	if (!device) {
		[self end:@"no-camera" error:@""];
		return;
	}
	_front = device.position == AVCaptureDevicePositionFront;
	_hasOther = wanted && other;
	NSError *error = nil;
	AVCaptureDeviceInput *input = [AVCaptureDeviceInput deviceInputWithDevice:device error:&error];
	if (!input) {
		BOOL refused = [AVCaptureDevice authorizationStatusForMediaType:AVMediaTypeVideo] != AVAuthorizationStatusAuthorized;
		[self end:refused ? @"refused" : @"failed" error:error.localizedDescription ?: @""];
		return;
	}
	_session = [AVCaptureSession new];
	// The audio session is the one of VGIAudioSession.
	_session.automaticallyConfiguresApplicationAudioSession = NO;
	_output = [AVCaptureVideoDataOutput new];
	_output.videoSettings = @{ (id)kCVPixelBufferPixelFormatTypeKey : @(kCVPixelFormatType_32BGRA) };
	[_output setSampleBufferDelegate:self queue:_queue];
	[_session beginConfiguration];
	if ([_session canAddInput:input]) {
		[_session addInput:input];
	}
	if ([_session canAddOutput:_output]) {
		[_session addOutput:_output];
	}
	_session.sessionPreset = [self presetOf:_session];
	AVCaptureConnection *connection = [_output connectionWithMediaType:AVMediaTypeVideo];
	connection.videoOrientation = orientation;
	connection.automaticallyAdjustsVideoMirroring = NO;
	connection.videoMirrored = NO;
	[_session commitConfiguration];
	NSNotificationCenter *center = NSNotificationCenter.defaultCenter;
	[center addObserver:self selector:@selector(interrupted:) name:AVCaptureSessionWasInterruptedNotification object:_session];
	[center addObserver:self selector:@selector(broken:) name:AVCaptureSessionRuntimeErrorNotification object:_session];
	[_session startRunning];
}

- (void)interrupted:(NSNotification *)notification {
	NSInteger reason = [notification.userInfo[AVCaptureSessionInterruptionReasonKey] integerValue];
	NSString *name = reason == AVCaptureSessionInterruptionReasonVideoDeviceNotAvailableInBackground ? @"background" : @"in-use";
	dispatch_async(_queue, ^{ [self end:name error:@""]; });
}

- (void)broken:(NSNotification *)notification {
	NSError *error = notification.userInfo[AVCaptureSessionErrorKey];
	dispatch_async(_queue, ^{ [self end:@"failed" error:error.localizedDescription ?: @""]; });
}

- (void)captureOutput:(AVCaptureOutput *)output didOutputSampleBuffer:(CMSampleBufferRef)sample fromConnection:(AVCaptureConnection *)connection {
	@synchronized(self) {
		if (_ended || _waiting) {
			return;
		}
	}
	CVPixelBufferRef pixels = CMSampleBufferGetImageBuffer(sample);
	if (!pixels || CVPixelBufferLockBaseAddress(pixels, kCVPixelBufferLock_ReadOnly) != kCVReturnSuccess) {
		return;
	}
	VGIPicture *picture = [VGIPicture new];
	picture.width = CVPixelBufferGetWidth(pixels);
	picture.height = CVPixelBufferGetHeight(pixels);
	NSMutableData *rgba = [NSMutableData dataWithLength:picture.width * picture.height * 4];
	vImage_Buffer from = { CVPixelBufferGetBaseAddress(pixels), (vImagePixelCount)picture.height, (vImagePixelCount)picture.width, CVPixelBufferGetBytesPerRow(pixels) };
	vImage_Buffer to = { rgba.mutableBytes, (vImagePixelCount)picture.height, (vImagePixelCount)picture.width, (size_t)picture.width * 4 };
	const uint8_t order[4] = { 2, 1, 0, 3 };
	vImagePermuteChannels_ARGB8888(&from, &to, order, kvImageNoFlags);
	CVPixelBufferUnlockBaseAddress(pixels, kCVPixelBufferLock_ReadOnly);
	picture.rgba = rgba;
	if (!_opened) {
		_opened = YES;
		_onEvent(@{ @"id" : @(_request), @"state" : @"opened", @"facing" : _front ? @"user" : @"environment", @"hasOtherFacing" : @(_hasOther) });
	}
	@synchronized(self) {
		_newest = picture;
		_waiting = picture;
	}
	_onFrame();
}

- (void)close:(NSString *)reason {
	dispatch_async(_queue, ^{ [self end:reason error:@""]; });
}

- (void)end:(NSString *)reason error:(NSString *)error {
	if (_ended) {
		return;
	}
	[NSNotificationCenter.defaultCenter removeObserver:self];
	[_output setSampleBufferDelegate:nil queue:nil];
	[_session stopRunning];
	_session = nil;
	_output = nil;
	@synchronized(self) {
		_ended = YES;
		_newest = nil;
		_waiting = nil;
		_shown = nil;
	}
	_onEvent(@{ @"id" : @(_request), @"state" : @"ended", @"reason" : reason, @"error" : error });
}

// MARK: Pictures

- (NSDictionary *)take {
	@synchronized(self) {
		VGIPicture *picture = _waiting;
		if (!picture) {
			return @{};
		}
		_waiting = nil;
		_shown = picture;
		return @{ @"width" : @(picture.width), @"height" : @(picture.height), @"rgba" : picture.rgba };
	}
}

- (NSData *)grey:(NSInteger)columns rows:(NSInteger)rows {
	VGIPicture *picture;
	@synchronized(self) {
		picture = _shown;
	}
	if (!picture || columns < 1 || rows < 1) {
		return [NSData data];
	}
	const uint8_t *rgba = static_cast<const uint8_t *>(picture.rgba.bytes);
	NSMutableData *grey = [NSMutableData dataWithLength:columns * rows];
	uint8_t *cells = static_cast<uint8_t *>(grey.mutableBytes);
	// One pixel of 4 x 4, or more when the cells are small.
	const NSInteger stepX = MIN(4, MAX(1, picture.width / columns / 4));
	const NSInteger stepY = MIN(4, MAX(1, picture.height / rows / 4));
	for (NSInteger row = 0; row < rows; row++) {
		const NSInteger top = row * picture.height / rows;
		const NSInteger bottom = MAX(top + 1, (row + 1) * picture.height / rows);
		for (NSInteger column = 0; column < columns; column++) {
			const NSInteger left = column * picture.width / columns;
			const NSInteger right = MAX(left + 1, (column + 1) * picture.width / columns);
			int64_t sum = 0;
			int64_t count = 0;
			for (NSInteger y = top; y < bottom; y += stepY) {
				for (NSInteger x = left; x < right; x += stepX) {
					const uint8_t *pixel = rgba + (y * picture.width + x) * 4;
					sum += 77 * pixel[0] + 150 * pixel[1] + 29 * pixel[2];
					count++;
				}
			}
			cells[row * columns + column] = (uint8_t)(sum / count >> 8);
		}
	}
	return grey;
}

+ (VGIEvent *)noJpeg {
	return @{ @"jpeg" : [NSData data], @"error" : @"The camera has ended." };
}

- (void)jpeg:(NSInteger)longSide shortSide:(NSInteger)shortSide quality:(NSInteger)quality reply:(VGIReport)reply {
	VGIPicture *picture;
	@synchronized(self) {
		picture = _newest;
	}
	if (!picture) {
		reply(VGICameraStream.noJpeg);
		return;
	}
	dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
		double scale = MIN(1.0, MIN((double)longSide / MAX(picture.width, picture.height), (double)shortSide / MIN(picture.width, picture.height)));
		CGSize size = CGSizeMake(MAX(1, round(picture.width * scale)), MAX(1, round(picture.height * scale)));
		CGColorSpaceRef colors = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
		CGDataProviderRef provider = CGDataProviderCreateWithCFData((__bridge CFDataRef)picture.rgba);
		CGImageRef image = CGImageCreate(picture.width, picture.height, 8, 32, picture.width * 4, colors, (CGBitmapInfo)kCGImageAlphaNoneSkipLast, provider, nullptr, true, kCGRenderingIntentDefault);
		UIGraphicsImageRendererFormat *format = [UIGraphicsImageRendererFormat new];
		format.scale = 1;
		format.opaque = YES;
		UIImage *full = [UIImage imageWithCGImage:image];
		NSData *bytes = [[[UIGraphicsImageRenderer alloc] initWithSize:size format:format]
				JPEGDataWithCompressionQuality:quality / 100.0
									   actions:^(UIGraphicsImageRendererContext *) { [full drawInRect:CGRectMake(0, 0, size.width, size.height)]; }];
		CGImageRelease(image);
		CGDataProviderRelease(provider);
		CGColorSpaceRelease(colors);
		reply(@{ @"jpeg" : bytes ?: [NSData data], @"width" : @((NSInteger)size.width), @"height" : @((NSInteger)size.height), @"error" : @"" });
	});
}

@end
