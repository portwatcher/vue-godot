#import "launch_screen.h"

#import "support.h"

#import <QuartzCore/QuartzCore.h>

namespace {

const NSInteger kPicturesPerSecond = 60;
/** A page is on the screen after this many pictures. */
const NSInteger kFirstPage = 3;
/** An app that never says that a page follows, such as one that failed to start, shows itself after 3 s. */
const NSInteger kLongest = 3 * kPicturesPerSecond;

} // namespace

@implementation VGILaunchScreen {
	UIView *_cover;
	CADisplayLink *_pictures;
	NSInteger _left;
}

- (instancetype)init {
	NSBundle *app = NSBundle.mainBundle;
	NSString *name = app.infoDictionary[@"UILaunchStoryboardName"];
	UIView *game = vgi::game().viewIfLoaded;
	if (!(self = [super init]) || !game || !name || ![app pathForResource:name ofType:@"storyboardc"]) {
		return nil;
	}
	_cover = [UIStoryboard storyboardWithName:name bundle:app].instantiateInitialViewController.view;
	_cover.frame = game.bounds;
	_cover.autoresizingMask = UIViewAutoresizingFlexibleWidth | UIViewAutoresizingFlexibleHeight;
	[game addSubview:_cover];
	_left = kLongest;
	// It counts only while the main thread is free, so a scene that loads for long does not end it.
	_pictures = [CADisplayLink displayLinkWithTarget:self selector:@selector(countPicture)];
	_pictures.preferredFramesPerSecond = kPicturesPerSecond;
	[_pictures addToRunLoop:NSRunLoop.mainRunLoop forMode:NSRunLoopCommonModes];
	return self;
}

- (void)countPicture {
	if (--_left > 0) {
		return;
	}
	[_pictures invalidate];
	_pictures = nil;
	[_cover removeFromSuperview];
	_cover = nil;
}

- (void)pageFollows {
	_left = MIN(_left, kFirstPage);
}

@end
