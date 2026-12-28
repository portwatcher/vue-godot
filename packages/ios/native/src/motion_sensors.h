#import "support.h"

/** The latest value of each running sensor; JavaScript reads it when it draws. iOS stops them in the background. */
@interface VGIMotionSensors : NSObject

/** `gyroscope` (radians in a second) or `rotation-vector` (a quaternion). NO when the phone does not have the sensor. */
- (BOOL)start:(NSString *)kind hz:(NSInteger)hz;
- (void)stop:(NSString *)kind;
/** `{ x, y, z, w, timestamp }`; empty before the first value. */
- (NSDictionary *)read:(NSString *)kind;

@end
