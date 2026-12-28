#import "motion_sensors.h"

#import <CoreMotion/CoreMotion.h>

@implementation VGIMotionSensors {
	CMMotionManager *_manager;
}

- (instancetype)init {
	if ((self = [super init])) {
		_manager = [CMMotionManager new];
	}
	return self;
}

- (BOOL)start:(NSString *)kind hz:(NSInteger)hz {
	NSTimeInterval interval = 1.0 / MIN(200, MAX(1, hz));
	if ([kind isEqualToString:@"gyroscope"] && _manager.gyroAvailable) {
		_manager.gyroUpdateInterval = interval;
		[_manager startGyroUpdates];
		return YES;
	}
	if ([kind isEqualToString:@"rotation-vector"] && _manager.deviceMotionAvailable) {
		_manager.deviceMotionUpdateInterval = interval;
		[_manager startDeviceMotionUpdatesUsingReferenceFrame:CMAttitudeReferenceFrameXArbitraryZVertical];
		return YES;
	}
	return NO;
}

- (void)stop:(NSString *)kind {
	if ([kind isEqualToString:@"gyroscope"]) {
		[_manager stopGyroUpdates];
	} else if ([kind isEqualToString:@"rotation-vector"]) {
		[_manager stopDeviceMotionUpdates];
	}
}

- (NSDictionary *)read:(NSString *)kind {
	CMGyroData *gyro = [kind isEqualToString:@"gyroscope"] ? _manager.gyroData : nil;
	if (gyro) {
		CMRotationRate rate = gyro.rotationRate;
		return @{ @"x" : @(rate.x), @"y" : @(rate.y), @"z" : @(rate.z), @"w" : @0, @"timestamp" : @(gyro.timestamp * 1000) };
	}
	CMDeviceMotion *motion = [kind isEqualToString:@"rotation-vector"] ? _manager.deviceMotion : nil;
	if (motion) {
		CMQuaternion turn = motion.attitude.quaternion;
		return @{ @"x" : @(turn.x), @"y" : @(turn.y), @"z" : @(turn.z), @"w" : @(turn.w), @"timestamp" : @(motion.timestamp * 1000) };
	}
	return @{};
}

@end
