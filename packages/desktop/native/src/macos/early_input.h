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
// Input also ends the pause
//
// Godot pauses 6.9 ms after a frame in the low processor mode, or as long as `max_fps` says, and nothing ends that pause. So this
// waits before the frame, in a way that input ends:
//
// - It waits until the time to which Godot would sleep after its frame. Godot then finds that this time is over and does not sleep.
//   The rate of the frames is the same. When this does not wait, Godot sleeps as always: also in menus, in dialogs, and when the
//   wait ends for no reason.
// - Godot still counts one pause for each frame. A frame that starts early is not one more frame, so the limit holds.
// - The run loop waits in a mode of its own. No timer and no other work of the main thread runs in it, as in the sleep of Godot. An
//   event wakes it: AppKit reads the events on a thread of its own, which wakes the run loop in each mode.
// - Keys, buttons and the first turn of a wheel end the pause. Moves of the mouse and further turns wait for the frame, or they
//   would start one all the time.
// - Input never waits longer than with the sleep of Godot. It can wait as long in two cases: when it comes in the sleep of Godot
//   after a frame that started early, and when it comes in the 30 microseconds in which this looks for events.
// - It costs 25,000 to 40,000 instructions for each frame, so it stops 10 seconds after the last event of the app. An app at rest
//   does what it did before. The first event after that waits for the end of the pause.
//
// Plain AppKit (no Godot types): scripts/check-early-input.mjs compiles early_input.mm with
// native/tests/early_input_check.mm and checks it.
#pragma once

#include <cstdint>

namespace vgd_macos {

struct EarlyInputOptions {
	bool (*had_frame)() = nullptr; // Has Godot finished a frame?
	// Seconds from one frame to the next that Godot keeps with its pause now, 0 without a pause. Null: input does not end the pause.
	double (*pause)() = nullptr;
	int64_t (*frames_drawn)() = nullptr; // Needed with `pause`.
	// For a check:
	uint32_t (*input_count)() = nullptr; // instead of the number of macOS
	double seconds_after_input = 10;
};

// On the main thread, after the application object exists. True when it runs now.
bool early_input_install(const EarlyInputOptions &options);
bool early_input_installed();
bool early_input_ends_pause();
void early_input_uninstall();

} // namespace vgd_macos
