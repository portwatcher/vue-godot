// Checks prompt_return.mm without a screen: a fake app, a virtual clock and a
// fake window server that, when a system prompt closes, makes the most recent
// app that was front *as a regular app* the front app (what the screen proofs
// of 2026-12-17 showed). Prints PROMPT_RETURN {json}; exits 1 on a failure.
#import <Foundation/Foundation.h>

#include <algorithm>
#include <string>
#include <vector>

#include "../src/macos/prompt_return.h"

using namespace vgd_macos;

namespace {

struct Timer {
	double at;
	uint64_t order;
	void (^block)(void);
};

struct Env {
	double now = 0;
	uint64_t order = 0;
	std::vector<Timer> timers;
	bool regular = false; // the app's policy now (accessory at the start)
	bool configured_accessory = true;
	bool enabled = true;
	bool active = true;
	// The app was front while it had the regular policy (the window server
	// hands the front back only to such an app).
	bool front_as_regular = false;
	std::string front = "app"; // "app", "prompt", "browser"
	int dock_icon_shown = 0;
};

Env env;
std::vector<std::string> failures;
std::vector<std::string> passed;

void check(bool condition, const std::string &what) {
	if (!condition) {
		failures.push_back(what);
	}
}

void run_until(double end) {
	for (;;) {
		auto next = std::min_element(env.timers.begin(), env.timers.end(), [](const Timer &a, const Timer &b) {
			return a.at < b.at || (a.at == b.at && a.order < b.order);
		});
		if (next == env.timers.end() || next->at > end) {
			break;
		}
		Timer timer = *next;
		env.timers.erase(next);
		env.now = timer.at;
		timer.block();
	}
	env.now = end;
}

void install() {
	env = Env();
	PromptReturnHooks hooks;
	hooks.app_active = ^BOOL {
		return env.active;
	};
	hooks.may_switch = ^BOOL {
		return env.enabled && env.configured_accessory && !env.regular;
	};
	hooks.set_regular = ^(BOOL regular) {
		env.regular = regular;
		if (regular) {
			env.dock_icon_shown++;
			if (env.front == "app") {
				env.front_as_regular = true; // front while regular
			}
		} else {
			env.front_as_regular = false;
		}
	};
	hooks.after = ^(double seconds, void (^block)(void)) {
		env.timers.push_back({ env.now + seconds, env.order++, block });
	};
	prompt_return_install(hooks);
}

void prompt_opens() {
	env.active = false;
	env.front = "prompt";
}

void prompt_closes() {
	if (env.front_as_regular) {
		env.front = "app";
		env.active = true;
	} else {
		env.front = "browser";
	}
}

void scenario_regular_before_prompt() {
	install();
	check(prompt_return_begin(true), "before: switched at the start of the operation");
	check(env.regular && env.dock_icon_shown == 1, "before: regular before the prompt shows");
	prompt_opens();
	run_until(3.0);
	prompt_closes();
	check(env.active && env.front == "app", "before: the app is front again after the prompt");
	prompt_return_end();
	check(env.regular, "before: still regular right after the operation");
	run_until(3.0 + kPromptReturnSettle + 0.01);
	check(!env.regular, "before: accessory again after the settle time");
	check(!prompt_return_switch_active(), "before: switch off");
	passed.push_back("regular-before-prompt-returns-front");
}

void scenario_setting_off() {
	install();
	env.enabled = false;
	check(!prompt_return_begin(true), "off: no switch");
	prompt_opens();
	prompt_closes();
	prompt_return_end();
	check(!env.active && env.front == "browser", "off: the browser takes the front (the defect)");
	passed.push_back("setting-off-reproduces-defect");
}

void scenario_cannot_prompt() {
	install();
	check(!prompt_return_begin(false), "no prompt: no switch");
	prompt_return_end();
	run_until(5.0);
	check(env.dock_icon_shown == 0, "no prompt: no Dock icon");
	passed.push_back("no-dock-icon-when-no-prompt-is-possible");
}

void scenario_not_active() {
	install();
	env.active = false;
	env.front = "browser"; // a tray action while the user is in the browser
	check(!prompt_return_begin(true), "inactive: no switch");
	env.front = "prompt";
	run_until(1.0);
	env.front = "browser"; // the prompt closes: back where the user was
	prompt_return_end();
	run_until(5.0);
	check(env.dock_icon_shown == 0 && !env.regular, "inactive: untouched");
	passed.push_back("inactive-app-untouched");
}

void scenario_overlapping() {
	install();
	prompt_return_begin(true);
	prompt_return_begin(true);
	check(env.dock_icon_shown == 1, "overlap: one switch");
	prompt_return_end();
	run_until(2.0);
	check(env.regular, "overlap: regular while one is still running");
	prompt_return_end();
	run_until(3.0);
	check(!env.regular, "overlap: accessory after the last one");
	passed.push_back("overlapping-operations");
}

void scenario_next_within_settle() {
	install();
	prompt_return_begin(true);
	prompt_return_end();
	run_until(kPromptReturnSettle / 2);
	prompt_return_begin(true); // a second prompt right after the first
	run_until(2.0);
	check(env.regular && env.dock_icon_shown == 1, "settle: no flicker between two prompts");
	prompt_return_end();
	run_until(3.0);
	check(!env.regular, "settle: accessory after the second");
	passed.push_back("no-flicker-between-prompts");
}

void scenario_app_policy() {
	install();
	prompt_return_begin(true);
	prompt_return_drop_switch(); // the app makes itself regular meanwhile
	prompt_return_end();
	run_until(5.0);
	check(env.regular, "own: the app's own policy stays");
	passed.push_back("app-policy-kept");
}

void scenario_uninstall() {
	install();
	prompt_return_begin(true);
	prompt_return_end();
	prompt_return_uninstall();
	const bool regular = env.regular;
	run_until(5.0);
	check(env.regular == regular, "uninstall: no switch back after uninstall");
	check(prompt_return_pending() == 0 && !prompt_return_begin(true), "uninstall: inactive");
	passed.push_back("uninstall");
}

} // namespace

int main() {
	@autoreleasepool {
		scenario_regular_before_prompt();
		scenario_setting_off();
		scenario_cannot_prompt();
		scenario_not_active();
		scenario_overlapping();
		scenario_next_within_settle();
		scenario_app_policy();
		scenario_uninstall();
		NSMutableArray *names = [NSMutableArray array];
		for (const std::string &name : passed) {
			[names addObject:@(name.c_str())];
		}
		NSMutableArray *fails = [NSMutableArray array];
		for (const std::string &failure : failures) {
			[fails addObject:@(failure.c_str())];
		}
		NSDictionary *report = @{ @"scenarios" : @(passed.size()), @"passed" : names, @"failures" : fails };
		NSData *json = [NSJSONSerialization dataWithJSONObject:report options:0 error:nil];
		printf("PROMPT_RETURN %s\n", [[NSString alloc] initWithData:json encoding:NSUTF8StringEncoding].UTF8String);
		return failures.empty() ? 0 : 1;
	}
}
