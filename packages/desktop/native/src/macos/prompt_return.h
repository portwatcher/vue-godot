// An accessory app is a regular app while a system prompt that the add-on
// causes can show, so that macOS hands the front back to it (macOS).
//
// What the screen proofs showed (macOS 26, 2026-12-17, no input; an
// LSUIElement window stood in for SecurityAgent): when the prompt closed,
// macOS made the most recent app that was front *as a regular app* the front
// app. An accessory app that took the regular policy only after the prompt
// appeared was skipped (a browser in full screen got the front, and in a real
// run the Space changed with it); an app that had the regular policy while it
// was front got the front back. (0.0.3 switched after the prompt appeared: it
// did not work and is replaced by this.)
//
// So before an add-on operation that can show a system prompt (a Keychain
// request that macOS answered "interaction not allowed" without UI, the
// microphone request while undecided, the screen-recording request while not
// granted), an app that is active with the accessory policy takes the regular
// policy (a Dock icon appears). The accessory policy comes back
// kPromptReturnSettle seconds after the last such operation ended, when macOS
// has handed the front back. An operation that cannot prompt never switches.
// An app that is not active at that moment (a tray action while the user is
// in another app) is left as it is: the prompt opens over the other app, and
// macOS hands the front back to that app, where the user was.
//
// Off with vue_godot_desktop/macos/prompt_foreground_return=false. The hooks
// keep the logic testable without a screen (native/tests/prompt_return_check.mm).
#pragma once

#import <Foundation/Foundation.h>

namespace vgd_macos {

struct PromptReturnHooks {
	BOOL (^app_active)(void);
	// The configured policy is accessory, the app has it now, the setting is
	// on and the launch is over.
	BOOL (^may_switch)(void);
	// YES: the regular policy while a prompt can show; NO: back.
	void (^set_regular)(BOOL regular);
	void (^after)(double seconds, void (^block)(void));
};

// Seconds after the last operation ended until the accessory policy returns.
extern const double kPromptReturnSettle;

void prompt_return_install(const PromptReturnHooks &hooks);
void prompt_return_uninstall();
// Main thread. An operation starts; `may_prompt`: it can show a system prompt
// now. Returns whether the regular policy is on for it.
bool prompt_return_begin(bool may_prompt);
// Main thread. The operation ended.
void prompt_return_end();
// The temporary regular policy is on.
bool prompt_return_switch_active();
// The app set a policy itself: keep it, no switch back.
void prompt_return_drop_switch();
// Operations running now (tests and diagnostics).
int prompt_return_pending();
// Switches to the regular policy since the install (tests and diagnostics).
int prompt_return_switch_count();

} // namespace vgd_macos
