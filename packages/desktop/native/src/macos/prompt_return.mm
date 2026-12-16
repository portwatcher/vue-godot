#include "prompt_return.h"

namespace vgd_macos {

const double kPromptReturnCheck = 0.1;
const double kPromptReturnGrace = 1.5;

namespace {

PromptReturnHooks g_hooks;
bool g_installed = false;
int g_pending = 0;
bool g_switched = false;
int g_switch_count = 0;
// Ends timers from before an uninstall, a switch back or a newer end.
uint64_t g_generation = 0;

void switch_back() {
	if (g_switched) {
		g_switched = false;
		g_hooks.set_regular(NO);
	}
}

void check_front(uint64_t generation) {
	if (!g_installed || generation != g_generation || g_switched || g_pending == 0) {
		return;
	}
	if (g_hooks.app_active() || !g_hooks.front_is_prompt() || !g_hooks.may_switch()) {
		return;
	}
	g_switched = true;
	g_switch_count++;
	g_hooks.set_regular(YES);
}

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

void prompt_return_begin() {
	if (g_installed) {
		g_pending++;
	}
}

void prompt_return_end() {
	if (!g_installed || g_pending == 0) {
		return;
	}
	g_pending--;
	if (g_pending > 0 || !g_switched) {
		return;
	}
	if (g_hooks.app_active()) {
		switch_back();
		return;
	}
	// The prompt closed; macOS hands the front back now. If it went
	// elsewhere (the user clicked another app), the Dock icon goes after the
	// grace period.
	const uint64_t generation = ++g_generation;
	g_hooks.after(kPromptReturnGrace, ^{
		if (g_installed && generation == g_generation && g_pending == 0 && !g_hooks.app_active()) {
			switch_back();
		}
	});
}

void prompt_return_app_resigned() {
	if (!g_installed || g_pending == 0 || g_switched) {
		return;
	}
	const uint64_t generation = ++g_generation;
	g_hooks.after(kPromptReturnCheck, ^{
		check_front(generation);
	});
}

void prompt_return_app_activated() {
	if (!g_installed) {
		return;
	}
	g_generation++;
	switch_back();
}

void prompt_return_front_changed() {
	if (!g_installed || !g_switched || g_hooks.app_active() || !g_hooks.front_is_other_regular_app()) {
		return;
	}
	// The user went to another app (for example System Settings from the
	// prompt): no Dock icon for the rest of the operation.
	const uint64_t generation = ++g_generation;
	g_hooks.after(kPromptReturnGrace, ^{
		if (g_installed && generation == g_generation && g_switched && !g_hooks.app_active()) {
			switch_back();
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
