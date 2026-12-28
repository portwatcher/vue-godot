// Apple deprecated OpenGL ES, and the Compatibility renderer of Godot draws with it.
#define GLES_SILENCE_DEPRECATION

#import "kept_picture.h"

#import "support.h"

#import <OpenGLES/EAGLDrawable.h>
#import <QuartzCore/QuartzCore.h>

/** What each layer of Godot's view can do: make its buffers again. */
@protocol VGIGodotLayer
- (void)layoutDisplayLayer;
@end

namespace vgi {

void keep_last_picture() {
	for (CALayer *layer in game().viewIfLoaded.layer.sublayers) {
		if (![layer isKindOfClass:CAEAGLLayer.class] || ![layer respondsToSelector:@selector(layoutDisplayLayer)]) {
			continue;
		}
		CAEAGLLayer *screen = (CAEAGLLayer *)layer;
		NSMutableDictionary<NSString *, id> *properties = [NSMutableDictionary dictionaryWithDictionary:screen.drawableProperties];
		properties[kEAGLDrawablePropertyRetainedBacking] = @YES;
		screen.drawableProperties = properties;
		// Only a new buffer gets the new properties.
		[(id<VGIGodotLayer>)screen layoutDisplayLayer];
	}
}

} // namespace vgi
