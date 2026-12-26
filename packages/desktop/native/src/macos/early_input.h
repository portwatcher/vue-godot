// Input before the frame (macOS).
//
// Godot runs one frame each time the run loop of the app is about to sleep, and its pause between two frames is a plain
// sleep. A key that arrives in this pause waits in the queue of the window server. After the pause the run loop often serves
// its own wake-up first and comes to the next frame before it looks at that queue: the key then waits one more frame.
//
// So this takes all waiting events first. It hands them to -[NSApplication sendEvent:] as -[NSApplication run] does, in the
// same order, right before Godot starts its frame.
//
// - Only for a run loop in the default mode. A menu, a dialog of the system and the drag of a window edge have modes of their
//   own, and take their events themselves.
// - Only while there is input. To look costs about 25,000 instructions, and macOS counts all input of the session: a number that
//   costs a hundredth of that. An event that is not in the number, such as one that a program sends to this process alone, takes
//   the usual way.
// - Never during a frame, also not during one that runs while a menu is open. Code in a frame can run the run loop too, and
//   JavaScript would get events in the middle of a call.
// - Never before the first frame is over. The app and its JavaScript start before it, and can run the run loop too.
//
// Plain AppKit (no Godot types): scripts/check-early-input.mjs compiles early_input.mm with
// native/tests/early_input_check.mm and checks it.
#pragma once

#include <cstdint>

namespace vgd_macos {

// On the main thread, after the application object exists. True when it runs now. `had_frame` tells whether Godot has finished a
// frame. `input_count` stands in for the number of macOS in a check.
bool early_input_install(bool (*had_frame)(), uint32_t (*input_count)() = nullptr);
bool early_input_installed();
void early_input_uninstall();

} // namespace vgd_macos
