#include "prompt_return.h"

namespace vgd_macos {

const double kPromptReturnSettle = 0.5;

namespace {

PromptReturnHooks g_hooks;
bool g_installed = false;
int g_pending = 0;
bool g_switched = false;
int g_switch_count = 0;
// Ends a pending switch back after an uninstall, a newer operation or the
// app's own policy.
uint64_t g_generation = 0;

} // namespace

void prompt_return_install(const PromptReturnHooks &hooks) {
	g_hooks = hooks;
	g_installed = true;
	g_pending = 0;
	g_switched = false;
	g_switch_count = 0;
}

void prompt_return_uninstall() {
	g_installed = false;
	g_generation++;
	g_pending = 0;
	g_switched = false;
	g_hooks = PromptReturnHooks();
}

bool prompt_return_begin(bool may_prompt) {
	if (!g_installed) {
		return false;
	}
	g_pending++;
	g_generation++; // a switch back that waits for its settle time is not needed now
	if (may_prompt && !g_switched && g_hooks.app_active() && g_hooks.may_switch()) {
		g_switched = true;
		g_switch_count++;
		g_hooks.set_regular(YES);
	}
	return g_switched;
}

void prompt_return_end() {
	if (!g_installed || g_pending == 0) {
		return;
	}
	g_pending--;
	if (g_pending > 0 || !g_switched) {
		return;
	}
	// macOS hands the front back when the prompt closes; the operation's
	// result can arrive just before that.
	const uint64_t generation = ++g_generation;
	g_hooks.after(kPromptReturnSettle, ^{
		if (g_installed && generation == g_generation && g_pending == 0 && g_switched) {
			g_switched = false;
			g_hooks.set_regular(NO);
		}
	});
}

bool prompt_return_switch_active() {
	return g_installed && g_switched;
}

void prompt_return_drop_switch() {
	g_switched = false;
	g_generation++;
}

int prompt_return_pending() {
	return g_installed ? g_pending : 0;
}

int prompt_return_switch_count() {
	return g_switch_count;
}

} // namespace vgd_macos
