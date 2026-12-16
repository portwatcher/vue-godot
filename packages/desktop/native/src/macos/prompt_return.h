// An accessory app gets the front back after a system prompt that the add-on
// caused (macOS).
//
// What the unified log of a real run showed (macOS 26, 2026-12-17): an
// accessory app (LSUIElement, `foreground=0` in launchservicesd's SETFRONT
// lines) was the front app and read a Keychain item that an older build had
// written. securityd showed its "allow access" prompt; SecurityAgent became
// the front process. When the prompt closed, WindowServer's BringNextToFront
// made the most recent *regular* app the front process (a browser in full
// screen on its own Space), not the accessory app that was front before the
// prompt, and the Space changed with it. In the same log every agent window
// (SecurityAgent, UserNotificationCenter, a menu bar app) handed the front to
// the most recent regular app when it closed.
//
// So while an operation of the add-on that can show a system prompt runs
// (a Keychain request, the microphone or screen-capture request) and this app
// loses the front to a system prompt process (SecurityAgent,
// UserNotificationCenter, CoreServicesUIAgent, the accessibility prompt; not
// Spotlight, Notification Center or a menu bar extra), the app takes the
// regular policy (a Dock icon appears) so that macOS hands the front back to
// it when the prompt closes. The configured accessory policy comes back when
// the app is active again, when another regular app takes the front (the user
// chose "Open System Settings" or clicked elsewhere) and the app is still
// inactive after a grace period, or when no such operation is left and the app
// is still inactive after the grace period.
//
// Only for an app whose configured policy is accessory and that has it now;
// off with vue_godot_desktop/macos/prompt_foreground_return=false.
//
// The hooks keep the logic testable without a screen
// (native/tests/prompt_return_check.mm).
#pragma once

#import <Foundation/Foundation.h>

namespace vgd_macos {

struct PromptReturnHooks {
	BOOL (^app_active)(void);
	// The process that has the front now is a system prompt process.
	BOOL (^front_is_prompt)(void);
	// The process that has the front now is another regular app (the user
	// went there).
	BOOL (^front_is_other_regular_app)(void);
	// The configured policy is accessory, the app has it now, the setting is
	// on and the launch is over.
	BOOL (^may_switch)(void);
	// YES: the regular policy for the time of the prompt; NO: back.
	void (^set_regular)(BOOL regular);
	void (^after)(double seconds, void (^block)(void));
};

// Seconds after the app resigned active until the front process is read
// (the window server may report the change late).
extern const double kPromptReturnCheck;
// Seconds after the last operation ended until an app that is still not
// active goes back to the accessory policy.
extern const double kPromptReturnGrace;

void prompt_return_install(const PromptReturnHooks &hooks);
void prompt_return_uninstall();
// An operation that can show a system prompt starts / ends (main thread).
void prompt_return_begin();
void prompt_return_end();
// NSApplicationDidResignActiveNotification / DidBecomeActive (main thread).
void prompt_return_app_resigned();
void prompt_return_app_activated();
// Another app became the front app (NSWorkspaceDidActivateApplicationNotification).
void prompt_return_front_changed();
// The temporary regular policy is on.
bool prompt_return_switch_active();
// The app set a policy itself: keep it, no switch back.
void prompt_return_drop_switch();
// Operations running now (tests and diagnostics).
int prompt_return_pending();
// Switches to the regular policy since the install (tests and diagnostics).
int prompt_return_switch_count();

} // namespace vgd_macos
