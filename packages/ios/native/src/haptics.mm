#import "haptics.h"

#import <CoreHaptics/CoreHaptics.h>

@implementation VGIHaptics {
	UISelectionFeedbackGenerator *_selection;
	UINotificationFeedbackGenerator *_notification;
	NSMutableDictionary<NSNumber *, UIImpactFeedbackGenerator *> *_impacts;
}

- (instancetype)init {
	if ((self = [super init])) {
		_selection = [UISelectionFeedbackGenerator new];
		_notification = [UINotificationFeedbackGenerator new];
		_impacts = [NSMutableDictionary new];
	}
	return self;
}

- (void)impact:(UIImpactFeedbackStyle)style {
	UIImpactFeedbackGenerator *generator = _impacts[@(style)] ?: [[UIImpactFeedbackGenerator alloc] initWithStyle:style];
	_impacts[@(style)] = generator;
	[generator impactOccurred];
}

- (BOOL)play:(NSString *)kind {
	if ([kind isEqualToString:@"tick"]) {
		[_selection selectionChanged];
	} else if ([kind isEqualToString:@"click"]) {
		[self impact:UIImpactFeedbackStyleLight];
	} else if ([kind isEqualToString:@"confirm"]) {
		[_notification notificationOccurred:UINotificationFeedbackTypeSuccess];
	} else if ([kind isEqualToString:@"reject"]) {
		[_notification notificationOccurred:UINotificationFeedbackTypeError];
	} else {
		[self impact:[kind isEqualToString:@"heavy"] ? UIImpactFeedbackStyleHeavy : UIImpactFeedbackStyleMedium];
	}
	return CHHapticEngine.capabilitiesForHardware.supportsHaptics;
}

@end
