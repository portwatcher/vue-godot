// Checks the placement ladder of space_placement.mm without a screen: fake
// windows, a virtual clock and a fake activation policy that reaches the
// "window server" late. Two models of macOS are checked:
// - per order-in: a window joins another app's full-screen Space when it is
//   ordered in while the accessory policy is in effect;
// - sticky: a window joins it only if it was made while the accessory policy
//   was in effect (then a new native window is the way).
// Prints SPACE_PLACEMENT {json}; exits 1 on a failure.
#import <Foundation/Foundation.h>

#include <algorithm>
#include <string>
#include <vector>

#include "../src/macos/space_placement.h"

using namespace vgd_macos;

@interface FakeWindow : NSObject
@property(nonatomic) BOOL onSpace;
@property(nonatomic) BOOL madeUnderAccessory;
@property(nonatomic) NSInteger brings;
@property(nonatomic) BOOL recreatable;
@end
@implementation FakeWindow
@end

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
	bool regular = true; // the app's policy as set
	bool active = false;
	bool switch_allowed = true;
	double policy_changed_at = -100;
	double lag = 0.3; // seconds until the window server sees a policy change
	bool sticky = false;
	NSMutableArray<FakeWindow *> *windows = [NSMutableArray array];
	std::vector<std::string> reports;
	int switches_on = 0;
	int switches_off = 0;
	// Called on "recreate" when set: the app makes a new native window.
	bool recreate_on_report = false;
};

Env env;
std::vector<std::string> failures;

void check(bool condition, const std::string &what) {
	if (!condition) {
		failures.push_back(what);
	}
}

bool effective_accessory() {
	return !env.regular && env.now - env.policy_changed_at >= env.lag;
}

void set_regular(bool regular) {
	if (env.regular != regular) {
		env.regular = regular;
		env.policy_changed_at = env.now;
	}
}

FakeWindow *make_window() {
	FakeWindow *window = [FakeWindow new];
	// Made while another app's full-screen Space is active.
	window.madeUnderAccessory = effective_accessory();
	window.onSpace = window.madeUnderAccessory;
	window.recreatable = YES;
	[env.windows addObject:window];
	return window;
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

std::string report_name(id window, NSString *status, NSDictionary *state) {
	const NSUInteger index = [env.windows indexOfObjectIdenticalTo:window];
	return std::string(status.UTF8String) + ":" + std::to_string(index) + ":" +
			std::to_string([state[@"attempts"] integerValue]) + ":" +
			([state[@"accessory_switch"] boolValue] ? "switch" : "no-switch");
}

void install() {
	SpacePlacementHooks hooks;
	hooks.windows = ^NSArray * {
		return [env.windows copy];
	};
	hooks.on_active_space = ^BOOL(id window) {
		return ((FakeWindow *)window).onSpace;
	};
	hooks.bring = ^(id window) {
		FakeWindow *fake = window;
		fake.brings += 1;
		if (env.sticky ? fake.madeUnderAccessory : effective_accessory()) {
			fake.onSpace = YES;
		}
	};
	hooks.may_switch_to_accessory = ^BOOL {
		return env.switch_allowed && env.regular && !env.active;
	};
	hooks.accessory_now = ^BOOL {
		return !env.regular;
	};
	hooks.can_recreate = ^BOOL(id window) {
		return ((FakeWindow *)window).recreatable;
	};
	hooks.set_accessory = ^(BOOL accessory) {
		if (accessory) {
			env.switches_on += 1;
		} else {
			env.switches_off += 1;
		}
		set_regular(!accessory);
	};
	hooks.after = ^(double seconds, void (^block)(void)) {
		env.timers.push_back({ env.now + seconds, env.order++, block });
	};
	hooks.now = ^double {
		return env.now;
	};
	hooks.report = ^(id window, NSString *status, NSDictionary *state) {
		env.reports.push_back(report_name(window, status, state));
		if (env.recreate_on_report && [status isEqualToString:@"recreate"]) {
			// The add-on emits the signal deferred: the controller hides and
			// shows the Godot window on a later main-loop iteration; the old
			// native window goes, a new one gets the all-Spaces behaviour.
			env.timers.push_back({ env.now + 0.02, env.order++, ^{
				[env.windows removeObjectIdenticalTo:window];
				make_window();
				space_placement_request();
			} });
		}
	};
	space_placement_install(hooks);
}

void reset(bool regular, bool sticky) {
	space_placement_uninstall();
	env = Env();
	env.regular = regular;
	env.sticky = sticky;
	install();
}

bool has_report(const std::string &prefix) {
	for (const std::string &report : env.reports) {
		if (report.rfind(prefix, 0) == 0) {
			return true;
		}
	}
	return false;
}

std::string reports() {
	std::string joined;
	for (const std::string &report : env.reports) {
		joined += (joined.empty() ? "" : ",") + report;
	}
	return joined;
}

} // namespace

int main() {
	@autoreleasepool {
		// 1. Already on the active Space: nothing is ordered in, no switch.
		reset(true, false);
		FakeWindow *window = make_window();
		window.onSpace = YES;
		space_placement_request();
		run_until(5);
		check(window.brings == 0 && env.switches_on == 0 && env.reports.empty(), "on space: untouched " + reports());
		check([space_placement_state(window)[@"status"] isEqualToString:@"idle"], "on space: idle");

		// 2. Back to accessory, the policy reaches the window server after
		// 0.3 s: the 0.15 s order-in is too early, the 0.5 s one places it.
		reset(true, false);
		window = make_window();
		set_regular(false);
		space_placement_request();
		run_until(5);
		check(window.onSpace && window.brings == 2, "accessory lag: placed at the second order-in, brings=" + std::to_string(window.brings));
		check(env.switches_on == 0, "accessory lag: no switch");
		check(env.reports == std::vector<std::string>{ "placed:0:2:no-switch" }, "accessory lag: one report " + reports());

		// 3. Regular and not active: the accessory switch, then back to regular.
		reset(true, false);
		window = make_window();
		space_placement_request();
		run_until(0.2);
		check(space_placement_switch_active(), "regular: switch on at the first order-in");
		check([space_placement_state(window)[@"status"] isEqualToString:@"pending"], "regular: pending");
		run_until(5);
		check(window.onSpace, "regular: placed through the switch");
		check(env.switches_on == 1 && env.switches_off == 1 && env.regular, "regular: switched back to regular");
		check(!space_placement_switch_active(), "regular: switch off");
		check(env.reports == std::vector<std::string>{ "placed:0:2:switch" }, "regular: report " + reports());

		// 4. Regular and active (or the switch disabled): no switch; reported failed.
		reset(true, false);
		env.active = true;
		window = make_window();
		space_placement_request();
		run_until(5);
		check(!window.onSpace && window.brings == 3 && env.switches_on == 0, "active: three order-ins, no switch");
		check(env.reports == std::vector<std::string>{ "failed:0:3:no-switch" }, "active: failed " + reports());
		reset(true, false);
		env.switch_allowed = false;
		window = make_window();
		space_placement_request();
		run_until(5);
		check(env.switches_on == 0 && has_report("failed:0:3"), "switch disabled: failed " + reports());

		// 5. Sticky model: order-ins never place the window; a new native
		// window made under the switch does, then the switch ends.
		reset(true, true);
		env.recreate_on_report = true;
		window = make_window();
		space_placement_request();
		run_until(8);
		FakeWindow *replacement = env.windows.lastObject;
		check(replacement != window && replacement.onSpace && replacement.brings == 0, "sticky: new window placed");
		check(has_report("recreate:0:3:switch"), "sticky: recreate reported " + reports());
		check(env.switches_on == 1 && env.switches_off == 1 && env.regular && !space_placement_switch_active(),
				"sticky: switched back after the new window was placed");

		// 6. A second recreate within 10 s is not asked for: failed instead.
		env.recreate_on_report = false;
		set_regular(true);
		env.reports.clear();
		FakeWindow *again = make_window();
		space_placement_request();
		run_until(14);
		check(has_report("failed:"), "recreate interval: failed " + reports());
		check(!has_report("recreate:"), "recreate interval: no second recreate");
		check(!space_placement_switch_active() && env.regular, "recreate interval: back to regular");
		(void)again;

		// 7. The sticky model under the accessory policy (the app's own):
		// recreate without a switch.
		reset(false, true);
		env.policy_changed_at = -100;
		env.recreate_on_report = true;
		window = make_window(); // made under accessory: placed
		window.onSpace = NO; // left on a desktop Space before the switch
		window.madeUnderAccessory = NO;
		space_placement_request();
		run_until(8);
		check(env.windows.lastObject.onSpace && env.switches_on == 0, "accessory sticky: new window placed without a switch");

		// 8. A new request supersedes the running one.
		reset(true, false);
		env.active = true;
		window = make_window();
		space_placement_request();
		run_until(0.2);
		space_placement_request();
		run_until(10);
		check(window.brings == 4, "supersede: 1 + 3 order-ins, brings=" + std::to_string(window.brings));
		check(env.reports.size() == 1, "supersede: one report " + reports());

		// 9. The app sets the accessory policy itself during the switch: it is kept.
		reset(true, true);
		window = make_window();
		space_placement_request();
		run_until(0.2);
		check(space_placement_switch_active(), "drop: switch on");
		space_placement_drop_switch(); // set_activation_policy("accessory")
		run_until(10);
		check(env.switches_off == 0 && !env.regular && !space_placement_switch_active(), "drop: the app's accessory policy is kept");

		// 10. The app becomes active during the switch (a click on a window,
		// keyboard input): back to regular at once, no second switch.
		reset(true, true);
		window = make_window();
		space_placement_request();
		run_until(0.2);
		env.active = true;
		space_placement_app_activated();
		check(env.switches_off == 1 && env.regular && !space_placement_switch_active(), "activated: back to regular at once");
		run_until(10);
		check(env.switches_on == 1, "activated: no second switch while active");

		// 10b. activateApp from the background, and macOS refuses the
		// activation (the app stays inactive): no second switch either.
		reset(true, true);
		window = make_window();
		space_placement_request();
		run_until(0.2);
		space_placement_app_activated(); // env.active stays false
		run_until(10);
		check(env.switches_on == 1 && env.switches_off == 1 && env.regular, "refused activation: no second switch " + std::to_string(env.switches_on));
		// A new window shown later may switch again.
		check(space_placement_begin_switch() && env.switches_on == 2, "refused activation: a later show switches again");
		run_until(20);

		// 16. A window the app cannot make anew (the main window): no switch,
		// three order-ins, failed at once at 2.5 s, no "recreate"; the 10 s
		// budget stays for the others.
		reset(true, true);
		env.recreate_on_report = true;
		window = make_window();
		window.recreatable = NO;
		space_placement_request();
		run_until(10);
		check(env.switches_on == 0 && window.brings == 3, "main: no switch, three order-ins");
		check(env.reports == std::vector<std::string>{ "failed:0:3:no-switch" }, "main: failed, no recreate " + reports());
		FakeWindow *pet = make_window();
		space_placement_request();
		run_until(20);
		check(has_report("recreate:1:3:switch") && env.windows.lastObject.onSpace, "main: the budget stays for the pet " + reports());

		// 17. Mixed: the pet is recreated, the main window reported failed.
		reset(true, true);
		env.recreate_on_report = true;
		FakeWindow *mainWindow = make_window();
		mainWindow.recreatable = NO;
		pet = make_window();
		space_placement_request();
		run_until(10);
		check(has_report("failed:0:") && has_report("recreate:1:"), "mixed: failed for main, recreate for pet " + reports());
		check(env.windows.lastObject.onSpace && env.regular && !space_placement_switch_active(), "mixed: pet placed, back to regular");
		(void)pet;

		// 18. Status: a window hidden during the placement is idle afterwards;
		// a "recreate" window that is placed later reads "placed".
		reset(true, true);
		FakeWindow *hidden = make_window();
		FakeWindow *kept = make_window();
		space_placement_request();
		run_until(0.2);
		[env.windows removeObjectIdenticalTo:hidden]; // hidden by the app
		kept.madeUnderAccessory = YES; // the next order-in places it
		run_until(10);
		check([space_placement_state(hidden)[@"status"] isEqualToString:@"idle"], "status: hidden window idle, not pending");
		check([space_placement_state(kept)[@"status"] isEqualToString:@"placed"], "status: kept window placed");
		reset(true, true);
		window = make_window(); // recreate asked, but the app makes none
		space_placement_request();
		run_until(2.55); // after the 2.5 s check, before the follow-up order-in
		check([space_placement_state(window)[@"status"] isEqualToString:@"recreate"], "status: recreate asked");
		window.onSpace = YES; // on the active Space before the follow-up order-in (a Space change)
		run_until(10);
		check([space_placement_state(window)[@"status"] isEqualToString:@"placed"], "status: recreate cleared once placed");

		// 19. A timer from before an uninstall does not act on a placement
		// requested after the next install.
		reset(true, false);
		env.active = true;
		window = make_window();
		space_placement_request(); // its timers stay queued
		space_placement_uninstall();
		install();
		space_placement_request();
		run_until(10);
		check(window.brings == 3, "reinstall: only the new placement orders in, brings=" + std::to_string(window.brings));

		// 12. The switch before the window is made (DesktopWindow.show): with a
		// window server that sees the policy at once, the new window is made
		// under the accessory policy and joins the active Space: no order-in, no
		// new native window, back to regular.
		reset(true, true);
		env.lag = 0;
		env.recreate_on_report = true;
		check(space_placement_begin_switch(), "begin: switch on");
		window = make_window();
		space_placement_request(); // set_window_all_spaces
		run_until(10);
		check(window.onSpace && window.brings == 0 && env.windows.count == 1, "begin: placed as made, brings=" + std::to_string(window.brings));
		check(env.reports.empty(), "begin: nothing to report " + reports());
		check(env.switches_on == 1 && env.switches_off == 1 && env.regular && !space_placement_switch_active(), "begin: back to regular");

		// 13. The policy reaches the window server late: the window is made
		// under regular after all; the new native window is the fallback.
		reset(true, true);
		env.recreate_on_report = true;
		check(space_placement_begin_switch(), "begin late: switch on");
		window = make_window();
		space_placement_request();
		run_until(10);
		check(env.windows.lastObject.onSpace && has_report("recreate:0:3:switch"), "begin late: placed by a new native window " + reports());
		check(env.switches_on == 1 && env.switches_off == 1 && env.regular, "begin late: one switch, back to regular");

		// 14. No switch while the app is active, with the switch turned off, or
		// with the accessory policy already.
		reset(true, true);
		env.active = true;
		check(!space_placement_begin_switch() && env.switches_on == 0, "begin: not while active");
		reset(true, true);
		env.switch_allowed = false;
		check(!space_placement_begin_switch() && env.switches_on == 0, "begin: not when turned off");
		reset(false, true);
		check(!space_placement_begin_switch() && env.switches_on == 0, "begin: not under accessory");

		// 15. The window is never shown: the switch does not stay on.
		reset(true, true);
		check(space_placement_begin_switch(), "begin unused: switch on");
		run_until(10);
		check(env.switches_off == 1 && env.regular && !space_placement_switch_active(), "begin unused: back to regular");

		// 11. Not installed: a request does nothing.
		space_placement_uninstall();
		space_placement_request();
		check(space_placement_state(window) == nil && !space_placement_switch_active(), "uninstalled: no state");

		NSMutableArray *list = [NSMutableArray array];
		for (const std::string &failure : failures) {
			[list addObject:@(failure.c_str())];
		}
		NSDictionary *report = @{
			@"failures" : list,
			@"attempt_delays" : @[ @(kSpacePlacementAttempts[0]), @(kSpacePlacementAttempts[1]), @(kSpacePlacementAttempts[2]) ],
			@"verify_delay" : @(kSpacePlacementVerify),
			@"recreate_interval" : @(kSpacePlacementRecreateInterval),
		};
		NSData *json = [NSJSONSerialization dataWithJSONObject:report options:0 error:nil];
		printf("SPACE_PLACEMENT %s\n", [[NSString alloc] initWithData:json encoding:NSUTF8StringEncoding].UTF8String);
		return failures.empty() ? 0 : 1;
	}
}
