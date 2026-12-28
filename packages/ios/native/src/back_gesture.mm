#import "back_gesture.h"

/** The part of the width, or the points in a second, after which the swipe goes back. */
static const CGFloat kFar = 0.35;
static const CGFloat kFast = 500;

@implementation VGIBackGesture {
	VGIReport _moves;
	VGIReport _ends;
	UIScreenEdgePanGestureRecognizer *_swipe;
}

- (instancetype)initWithMoves:(VGIReport)moves ends:(VGIReport)ends {
	if ((self = [super init])) {
		_moves = [moves copy];
		_ends = [ends copy];
		_swipe = [[UIScreenEdgePanGestureRecognizer alloc] initWithTarget:self action:@selector(swiped:)];
		_swipe.edges = UIRectEdgeLeft;
	}
	return self;
}

- (void)setEnabled:(BOOL)enabled {
	UIView *view = vgi::game().viewIfLoaded;
	if (enabled && _swipe.view != view) {
		[view addGestureRecognizer:_swipe];
	}
	_swipe.enabled = enabled;
}

- (void)swiped:(UIScreenEdgePanGestureRecognizer *)swipe {
	CGFloat progress = MAX(0, [swipe translationInView:swipe.view].x) / MAX(1, swipe.view.bounds.size.width);
	switch (swipe.state) {
		case UIGestureRecognizerStateBegan:
		case UIGestureRecognizerStateChanged:
			_moves(@{ @"phase" : @"progress", @"progress" : @(MIN(1, progress)), @"edge" : @"left" });
			break;
		case UIGestureRecognizerStateEnded: {
			CGFloat speed = [swipe velocityInView:swipe.view].x;
			BOOL back = speed > -kFast && (progress > kFar || speed > kFast);
			_ends(@{ @"phase" : back ? @"back" : @"cancel" });
			break;
		}
		case UIGestureRecognizerStateCancelled:
		case UIGestureRecognizerStateFailed:
			_ends(@{ @"phase" : @"cancel" });
			break;
		default:
			break;
	}
}

@end
