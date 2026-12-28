// Keeps the launch screen until the app has a page: Godot takes its own copy away before it loads the main scene.
#pragma once

#import <Foundation/Foundation.h>

@interface VGILaunchScreen : NSObject

/** Puts the launch screen of the app over the game; nil without one. Main thread. */
- (instancetype)init;

/** The app draws its first page in this turn. */
- (void)pageFollows;

@end
