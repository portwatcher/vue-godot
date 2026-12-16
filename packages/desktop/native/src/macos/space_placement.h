// Placement of all-Spaces windows on the active Space, another app's
// full-screen Space included (macOS).
//
// What the proofs on a real full-screen Space showed (Godot 4.8, macOS 26):
// - A window that was ordered in while the app had the accessory policy
//   joined the full-screen Space, and stayed there after the switch to the
//   regular policy.
// - A window that Godot made while the app had the regular policy (Godot
//   makes a new native window at every show) landed on a desktop Space. It
//   stayed there after the add-on gave it the all-Spaces behaviour and
//   ordered it in again, after three more order-ins under the accessory
//   policy, and after the switch back to the accessory policy.
// - A new native window that Godot made under the accessory policy joined
//   the full-screen Space and stayed after the switch back to regular. macOS
//   decides when a window is first ordered in.
//
// So a window should be made under the accessory policy:
// space_placement_begin_switch() switches before DesktopWindow lets Godot make
// the window (while the app has the regular policy and is not active). The
// placement then climbs a ladder, for the windows that are not on the active
// Space only:
// 1. order the window in again at 0.15 s, 0.5 s and 1.5 s after the request
//    (a policy change reaches the window server late);
// 2. while the app has the regular policy and is not active, and one of those
//    windows can get a new native window, switch to the accessory policy for
//    the time of the placement, then back;
// 3. if such a window is still off the active Space after 2.5 s while the app
//    has (or switched to) the accessory policy, ask the app for a new native
//    window ("recreate"), which Godot orders in under that policy as it did
//    at the launch; at most once per 10 s;
// 4. otherwise report "failed" (at once for a window that cannot get a new
//    native window, such as the main window).
//
// A placement runs from a request until it ends (placed or failed); requests
// meanwhile continue it, and "attempts" counts its order-ins. The app becoming
// active ends the switch, and the placement switches no more.
//
// The hooks keep the ladder testable without a screen
// (native/tests/space_placement_check.mm).
#pragma once

#import <Foundation/Foundation.h>

namespace vgd_macos {

struct SpacePlacementHooks {
	// Shown all-Spaces windows.
	NSArray *(^windows)(void);
	BOOL (^on_active_space)(id window);
	// Order the window out and in again.
	void (^bring)(id window);
	// The app has the regular policy, is not active, and the switch is allowed.
	BOOL (^may_switch_to_accessory)(void);
	// The app has the accessory (or prohibited) policy now.
	BOOL (^accessory_now)(void);
	// The app can give this window a new native window (DesktopWindow other
	// than the main window).
	BOOL (^can_recreate)(id window);
	// YES: the accessory policy for the time of the placement; NO: back.
	void (^set_accessory)(BOOL accessory);
	void (^after)(double seconds, void (^block)(void));
	double (^now)(void);
	// status: "placed" (after at least one retry), "recreate" or "failed".
	void (^report)(id window, NSString *status, NSDictionary *state);
};

extern const double kSpacePlacementAttempts[3]; // seconds after the request
extern const double kSpacePlacementVerify; // seconds after the request
extern const double kSpacePlacementRecreateInterval; // seconds

void space_placement_install(const SpacePlacementHooks &hooks);
void space_placement_uninstall();
// Start a placement (supersedes one that is running).
void space_placement_request();
// Before a new all-Spaces window is made: the accessory switch now, if the
// app may switch (see may_switch_to_accessory), and a placement that switches
// back once the window is on the active Space. True while the switch is on.
bool space_placement_begin_switch();
// The temporary accessory switch is on.
bool space_placement_switch_active();
// The app set a policy itself: keep it, no switch back.
void space_placement_drop_switch();
// The app became active, or activates itself (activation is asynchronous and
// macOS may refuse it): switch back now and switch no more in this placement.
void space_placement_app_activated();
// attempts, accessory_switch, status ("idle", "pending", "placed",
// "recreate", "failed") of one window.
NSDictionary *space_placement_state(id window);

} // namespace vgd_macos
