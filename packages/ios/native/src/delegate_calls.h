// The calls that iOS makes to Godot's own app delegate.
#pragma once

#import "support.h"

namespace vgi {

/** Runs `work` with the last argument of a method, and then the method. False when the delegate does not have it. */
bool before(SEL selector, void (^work)(id argument));

/** The same, and it adds the method when the delegate does not have it. Main thread only. */
void handle(SEL selector, void (^work)(id argument));

} // namespace vgi
