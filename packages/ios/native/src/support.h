// What all services use: events, and the screen of Godot's own app.
#pragma once

#import <UIKit/UIKit.h>

/** Something that happened, for JavaScript: the fields of one event. */
typedef NSDictionary<NSString *, id> VGIEvent;
typedef void (^VGIReport)(VGIEvent *event);

namespace vgi {

/** The view controller of the game; nil before the window is there. */
UIViewController *game();

/** The view controller that can show a page or a sheet of the system now. */
UIViewController *presenter();

/** The pixels of Godot for one point of UIKit. */
CGFloat pixels();

} // namespace vgi
