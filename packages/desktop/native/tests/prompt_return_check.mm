// Checks prompt_return.mm without a screen: a fake app, a virtual clock and a
// fake window server that, when a system prompt closes, makes the most recent
// regular app the front process (what the unified log of a real run showed).
// Prints PROMPT_RETURN {json}; exits 1 on a failure.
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
	bool active = true;
	// What has the front: "app", "prompt" (a system prompt process),
	// "browser" or "settings" (regular apps), "spotlight" (neither).
	std::string front = "app";
	int set_regular_yes = 0;
	int set_regular_no = 0;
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

void install(bool enabled = true) {
	env = Env();
	PromptReturnHooks hooks;
	hooks.app_active = ^BOOL {
		return env.active;
	};
	hooks.front_is_prompt = ^BOOL {
		return env.front == "prompt";
	};
	hooks.front_is_other_regular_app = ^BOOL {
		return env.front == "browser" || env.front == "settings";
	};
	hooks.may_switch = ^BOOL {
		return enabled && env.configured_accessory && !env.regular;
	};
	hooks.set_regular = ^(BOOL regular) {
		env.regular = regular;
		if (regular) {
			env.set_regular_yes++;
		} else {
			env.set_regular_no++;
		}
	};
	hooks.after = ^(double seconds, void (^block)(void)) {
		env.timers.push_back({ env.now + seconds, env.order++, block });
	};
	prompt_return_install(hooks);
}

// The prompt takes the front from the active app.
void prompt_opens() {
	if (env.active) {
		env.active = false;
		prompt_return_app_resigned();
	}
	env.front = "prompt";
}

// The prompt closes: the window server makes the most recent regular app the
// front process. The app was front before the prompt, so it wins only while
// it has the regular policy.
void prompt_closes() {
	if (env.regular) {
		env.front = "app";
		env.active = true;
		prompt_return_app_activated();
	} else {
		env.front = "browser";
	}
}

void scenario_prompt_returns_front() {
	install();
	prompt_return_begin();
	run_until(1.0);
	prompt_opens();
	run_until(1.05);
	check(!env.regular, "prompt: no switch before the check delay");
	run_until(1.2);
	check(env.regular, "prompt: regular while the prompt is open");
	check(prompt_return_switch_active(), "prompt: switch reported active");
	run_until(5.0);
	prompt_closes();
	prompt_return_end();
	check(env.active && env.front == "app", "prompt: the app is front again after the prompt");
	check(!env.regular, "prompt: accessory again once active");
	check(env.set_regular_yes == 1 && env.set_regular_no == 1, "prompt: one switch and one switch back");
	check(!prompt_return_switch_active(), "prompt: switch off at the end");
	run_until(10.0);
	check(!env.regular && env.active, "prompt: stays accessory and active");
	passed.push_back("prompt-returns-front");
}

void scenario_without_return() {
	install(false);
	prompt_return_begin();
	prompt_opens();
	run_until(1.0);
	prompt_closes();
	prompt_return_end();
	check(!env.active && env.front == "browser", "off: the regular app takes the front (the defect)");
	check(env.set_regular_yes == 0, "off: no switch");
	passed.push_back("setting-off-reproduces-defect");
}

void scenario_user_went_elsewhere() {
	install();
	prompt_return_begin();
	// The user clicks the browser while a quick Keychain read runs.
	env.active = false;
	env.front = "browser";
	prompt_return_app_resigned();
	run_until(1.0);
	prompt_return_end();
	check(env.set_regular_yes == 0, "elsewhere: no switch when a regular app took the front");
	passed.push_back("no-switch-for-regular-app");
}

void scenario_inactive_at_start() {
	install();
	env.active = false;
	env.front = "browser";
	prompt_return_begin();
	env.front = "prompt"; // the prompt opens over the browser; the app never resigns
	run_until(1.0);
	env.front = "browser";
	prompt_return_end();
	run_until(5.0);
	check(env.set_regular_yes == 0 && !env.regular, "inactive: no switch when the app was not front");
	passed.push_back("no-switch-when-inactive");
}

void scenario_front_went_elsewhere_after() {
	install();
	prompt_return_begin();
	prompt_opens();
	run_until(1.0);
	check(env.regular, "after: regular while the prompt is open");
	// The prompt closes and the user is already in the browser.
	env.front = "browser";
	prompt_return_end();
	run_until(2.0);
	check(env.regular, "after: still regular within the grace period");
	run_until(3.0);
	check(!env.regular, "after: accessory again after the grace period");
	check(env.set_regular_no == 1, "after: one switch back");
	passed.push_back("grace-period-switch-back");
}

void scenario_two_prompts() {
	install();
	prompt_return_begin();
	prompt_opens();
	run_until(1.0);
	prompt_closes();
	check(env.active && !env.regular, "two: first prompt returns the front");
	prompt_opens();
	run_until(2.0);
	check(env.regular, "two: regular again for the second prompt");
	prompt_closes();
	prompt_return_end();
	check(env.active && !env.regular, "two: second prompt returns the front");
	check(prompt_return_switch_count() == 2, "two: two switches");
	passed.push_back("two-prompts");
}

void scenario_configured_regular() {
	install();
	env.configured_accessory = false;
	env.regular = true;
	prompt_return_begin();
	prompt_opens();
	run_until(1.0);
	check(env.set_regular_yes == 0, "regular: no switch for a regular app");
	prompt_closes();
	prompt_return_end();
	check(env.active, "regular: a regular app gets the front back by itself");
	passed.push_back("regular-app-untouched");
}

void scenario_app_sets_policy() {
	install();
	prompt_return_begin();
	prompt_opens();
	run_until(1.0);
	check(env.regular, "own: switched");
	// The app makes itself regular (it opens its main window) during the prompt.
	prompt_return_drop_switch();
	prompt_closes();
	prompt_return_end();
	run_until(5.0);
	check(env.regular && env.set_regular_no == 0, "own: the app's own policy stays");
	passed.push_back("app-policy-kept");
}

void scenario_not_a_prompt() {
	install();
	prompt_return_begin();
	// Spotlight or Notification Center takes the front during a Keychain read.
	env.active = false;
	env.front = "spotlight";
	prompt_return_app_resigned();
	run_until(1.0);
	check(env.set_regular_yes == 0, "spotlight: no switch for a process that is not a system prompt");
	prompt_return_end();
	passed.push_back("no-switch-for-other-agents");
}

void scenario_open_settings() {
	install();
	prompt_return_begin(); // the screen-capture request holds its operation
	prompt_opens();
	run_until(1.0);
	check(env.regular, "settings: regular while the prompt is open");
	// "Open System Settings": a regular app takes the front, the operation still runs.
	env.front = "settings";
	prompt_return_front_changed();
	run_until(2.0);
	check(env.regular, "settings: still regular within the grace period");
	run_until(3.0);
	check(!env.regular, "settings: accessory again after the grace period, operation still running");
	check(prompt_return_pending() == 1, "settings: the operation is still pending");
	prompt_return_end();
	passed.push_back("other-regular-app-ends-switch");
}

void scenario_uninstall() {
	install();
	prompt_return_begin();
	prompt_opens();
	prompt_return_uninstall();
	run_until(5.0);
	check(env.set_regular_yes == 0, "uninstall: no switch after uninstall");
	prompt_return_end();
	check(prompt_return_pending() == 0, "uninstall: nothing pending");
	passed.push_back("uninstall");
}

} // namespace

int main() {
	@autoreleasepool {
		scenario_prompt_returns_front();
		scenario_without_return();
		scenario_user_went_elsewhere();
		scenario_inactive_at_start();
		scenario_front_went_elsewhere_after();
		scenario_two_prompts();
		scenario_configured_regular();
		scenario_app_sets_policy();
		scenario_not_a_prompt();
		scenario_open_settings();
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
