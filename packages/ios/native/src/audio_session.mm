#import "audio_session.h"

#import <AVFoundation/AVFoundation.h>

// The SDK of Xcode 26 gave the option a new name.
#ifdef __IPHONE_26_0
static const AVAudioSessionCategoryOptions kHeadset = AVAudioSessionCategoryOptionAllowBluetoothHFP;
#else
static const AVAudioSessionCategoryOptions kHeadset = AVAudioSessionCategoryOptionAllowBluetooth;
#endif

@implementation VGIAudioSession {
	VGIReport _focus;
	VGIReport _route;
	BOOL _watching;
	NSString *_lastOutput;

	// Under @synchronized(self): a capture has its own queue.
	/** Each focus, and whether other apps may go on quietly. */
	NSMutableDictionary<NSNumber *, NSNumber *> *_focuses;
	BOOL _capturing;
	BOOL _voiceCapture;
	/** What the project set; nil while nothing has changed it. */
	AVAudioSessionCategory _ownCategory;
	AVAudioSessionCategoryOptions _ownOptions;
}

- (instancetype)initWithFocus:(VGIReport)focus route:(VGIReport)route {
	if ((self = [super init])) {
		_focus = [focus copy];
		_route = [route copy];
		_focuses = [NSMutableDictionary new];
		NSNotificationCenter *center = NSNotificationCenter.defaultCenter;
		[center addObserver:self selector:@selector(interrupted:) name:AVAudioSessionInterruptionNotification object:nil];
		[center addObserver:self selector:@selector(routeChanged:) name:AVAudioSessionRouteChangeNotification object:nil];
	}
	return self;
}

/** Sets the category that the focuses and the capture need together. Under the lock. */
- (BOOL)apply:(NSError **)error {
	AVAudioSession *session = AVAudioSession.sharedInstance;
	if (!_ownCategory) {
		_ownCategory = session.category;
		_ownOptions = session.categoryOptions;
	}
	AVAudioSessionCategory category = _ownCategory;
	AVAudioSessionCategoryOptions options = _ownOptions;
	AVAudioSessionMode mode = AVAudioSessionModeDefault;
	if (_focuses.count > 0) {
		BOOL alone = [_focuses.allValues containsObject:@NO];
		options &= ~(AVAudioSessionCategoryOptionMixWithOthers | AVAudioSessionCategoryOptionDuckOthers);
		options |= alone ? 0 : AVAudioSessionCategoryOptionDuckOthers;
		// "Ambient" always plays with other apps, and the switch for silence turns it off.
		category = [category isEqualToString:AVAudioSessionCategoryAmbient] ? AVAudioSessionCategoryPlayback : category;
	}
	if (_capturing) {
		category = AVAudioSessionCategoryPlayAndRecord;
		options |= AVAudioSessionCategoryOptionDefaultToSpeaker | kHeadset | AVAudioSessionCategoryOptionAllowBluetoothA2DP;
		mode = _voiceCapture ? AVAudioSessionModeVoiceChat : AVAudioSessionModeDefault;
	}
	if ([session.category isEqualToString:category] && session.categoryOptions == options && [session.mode isEqualToString:mode]) {
		return YES;
	}
	return [session setCategory:category mode:mode options:options error:error];
}

- (BOOL)open:(NSError **)error {
	return [self apply:error] && [AVAudioSession.sharedInstance setActive:YES error:error];
}

- (BOOL)requestFocus:(NSInteger)focus mayDuck:(BOOL)mayDuck {
	@synchronized(self) {
		_focuses[@(focus)] = @(mayDuck);
		if ([self open:nil]) {
			return YES;
		}
		[self releaseFocus:focus];
		return NO;
	}
}

- (void)releaseFocus:(NSInteger)focus {
	@synchronized(self) {
		if (_focuses[@(focus)]) {
			[_focuses removeObjectForKey:@(focus)];
			// The session stays active: Godot plays through it.
			[self apply:nil];
		}
	}
}

- (BOOL)beginCapture:(BOOL)voice error:(NSError **)error {
	@synchronized(self) {
		_capturing = YES;
		_voiceCapture = voice;
		if ([self open:error]) {
			return YES;
		}
		[self endCapture];
		return NO;
	}
}

- (void)endCapture {
	@synchronized(self) {
		if (_capturing) {
			_capturing = NO;
			[self apply:nil];
		}
	}
}

- (void)interrupted:(NSNotification *)notification {
	NSDictionary *info = notification.userInfo;
	BOOL began = [info[AVAudioSessionInterruptionTypeKey] unsignedIntegerValue] == AVAudioSessionInterruptionTypeBegan;
	BOOL resumes = [info[AVAudioSessionInterruptionOptionKey] unsignedIntegerValue] & AVAudioSessionInterruptionOptionShouldResume;
	dispatch_async(dispatch_get_main_queue(), ^{
		BOOL gained = !began && resumes && [AVAudioSession.sharedInstance setActive:YES error:nil];
		NSArray<NSNumber *> *focuses;
		@synchronized(self) {
			focuses = self->_focuses.allKeys;
		}
		for (NSNumber *focus in focuses) {
			if (began || gained) {
				self->_focus(@{ @"id" : focus, @"state" : began ? @"paused" : @"gained" });
			}
		}
	});
}

- (void)watchRoute:(BOOL)on {
	_watching = on;
	_lastOutput = [self output];
}

- (void)routeChanged:(NSNotification *)notification {
	BOOL removed = [notification.userInfo[AVAudioSessionRouteChangeReasonKey] unsignedIntegerValue] == AVAudioSessionRouteChangeReasonOldDeviceUnavailable;
	dispatch_async(dispatch_get_main_queue(), ^{
		NSString *now = [self output];
		if (self->_watching && (removed || ![now isEqualToString:self->_lastOutput])) {
			self->_route(@{ @"output" : now, @"becomingNoisy" : @(removed) });
		}
		self->_lastOutput = now;
	});
}

- (NSString *)output {
	NSDictionary *names = @{
		AVAudioSessionPortBuiltInSpeaker : @"speaker",
		AVAudioSessionPortBuiltInReceiver : @"earpiece",
		AVAudioSessionPortHeadphones : @"wired",
		AVAudioSessionPortUSBAudio : @"wired",
		AVAudioSessionPortBluetoothA2DP : @"bluetooth",
		AVAudioSessionPortBluetoothHFP : @"bluetooth",
		AVAudioSessionPortBluetoothLE : @"bluetooth",
	};
	return names[AVAudioSession.sharedInstance.currentRoute.outputs.firstObject.portType ?: @""] ?: @"other";
}

- (NSArray<NSDictionary *> *)microphones {
	NSDictionary *builtIn = @{ @"id" : @"built-in", @"name" : @"Microphone" };
	NSMutableArray *devices = [NSMutableArray new];
	// iOS gives the list only while the category can record. The user's headset comes before the built-in one.
	for (AVAudioSessionPortDescription *input in AVAudioSession.sharedInstance.availableInputs) {
		if (![input.portType isEqualToString:AVAudioSessionPortBuiltInMic]) {
			[devices addObject:@{ @"id" : input.UID, @"name" : input.portName }];
		}
	}
	[devices addObject:builtIn];
	return devices;
}

@end
