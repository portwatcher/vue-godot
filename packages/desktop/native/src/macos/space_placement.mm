#include "space_placement.h"

namespace vgd_macos {

const double kSpacePlacementAttempts[3] = { 0.15, 0.5, 1.5 };
const double kSpacePlacementVerify = 2.5;
const double kSpacePlacementRecreateInterval = 10.0;

namespace {

SpacePlacementHooks g_hooks;
bool g_installed = false;
uint64_t g_generation = 0;
bool g_open = false; // a placement is running
bool g_switched = false; // the temporary accessory switch is on
bool g_switch_suppressed = false; // the app activated during this placement
double g_last_recreate = -1e9;
NSMapTable *g_states = nil; // window (weak) → NSMutableDictionary

NSMutableDictionary *state_for(id window) {
	NSMutableDictionary *state = [g_states objectForKey:window];
	if (state == nil) {
		state = [@{ @"attempts" : @0, @"accessory_switch" : @NO, @"status" : @"idle" } mutableCopy];
		[g_states setObject:state forKey:window];
	}
	return state;
}

NSArray *off_active_space() {
	NSMutableArray *result = [NSMutableArray array];
	for (id window in g_hooks.windows()) {
		if (!g_hooks.on_active_space(window)) {
			[result addObject:window];
		}
	}
	return result;
}

void switch_back() {
	if (g_switched) {
		g_switched = false;
		g_hooks.set_accessory(NO);
	}
}

bool in_progress(NSString *status) {
	return [status isEqualToString:@"pending"] || [status isEqualToString:@"recreate"];
}

void close_placement() {
	g_open = false;
	g_switch_suppressed = false;
	switch_back();
	// A window hidden during the placement is no longer being placed.
	NSArray *shown = g_hooks.windows();
	for (id window in g_states.keyEnumerator) {
		NSMutableDictionary *state = [g_states objectForKey:window];
		if (in_progress(state[@"status"]) && [shown indexOfObjectIdenticalTo:window] == NSNotFound) {
			state[@"status"] = @"idle";
		}
	}
}

void finish_placed() {
	for (id window in g_hooks.windows()) {
		NSMutableDictionary *state = [g_states objectForKey:window];
		NSString *status = state[@"status"];
		if (state != nil && (in_progress(status) || [status isEqualToString:@"failed"])) {
			state[@"status"] = @"placed";
			g_hooks.report(window, @"placed", [state copy]);
		}
	}
	close_placement();
}

bool any_recreatable(NSArray *windows) {
	for (id window in windows) {
		if (g_hooks.can_recreate(window)) {
			return true;
		}
	}
	return false;
}

void report_failed(id window) {
	NSMutableDictionary *state = state_for(window);
	state[@"status"] = @"failed";
	g_hooks.report(window, @"failed", [state copy]);
}

void attempt(uint64_t generation) {
	if (generation != g_generation || !g_open) {
		return;
	}
	NSArray *off = off_active_space();
	if (off.count == 0) {
		finish_placed();
		return;
	}
	// The switch serves the new native window of step 3: an existing window
	// keeps the Space it was first ordered in on.
	if (!g_switched && !g_switch_suppressed && any_recreatable(off) && g_hooks.may_switch_to_accessory()) {
		g_switched = true;
		g_hooks.set_accessory(YES);
	}
	for (id window in off) {
		NSMutableDictionary *state = state_for(window);
		if (!in_progress(state[@"status"])) {
			// A new placement of this window: count again.
			state[@"attempts"] = @0;
			state[@"accessory_switch"] = @NO;
		}
		state[@"status"] = @"pending";
		state[@"attempts"] = @([state[@"attempts"] integerValue] + 1);
		if (g_switched) {
			state[@"accessory_switch"] = @YES;
		}
		g_hooks.bring(window);
	}
}

void verify(uint64_t generation) {
	if (generation != g_generation || !g_open) {
		return;
	}
	NSArray *off = off_active_space();
	if (off.count == 0) {
		finish_placed();
		return;
	}
	NSMutableArray *recreatable = [NSMutableArray array];
	for (id window in off) {
		if (g_hooks.can_recreate(window)) {
			[recreatable addObject:window];
		} else {
			report_failed(window); // the main window, say: nothing more to try
		}
	}
	const double now = g_hooks.now();
	if (recreatable.count > 0 && (g_switched || g_hooks.accessory_now()) &&
			now - g_last_recreate >= kSpacePlacementRecreateInterval) {
		// A new native window made under the accessory policy joins the
		// active Space, as the window made at the launch did. The switch
		// stays on until the new window is placed; the new window requests a
		// placement when it gets the all-Spaces behaviour, and this one
		// checks once more in case the app makes none.
		g_last_recreate = now;
		for (id window in recreatable) {
			NSMutableDictionary *state = state_for(window);
			state[@"status"] = @"recreate";
			g_hooks.report(window, @"recreate", [state copy]);
		}
		space_placement_request();
		return;
	}
	for (id window in recreatable) {
		report_failed(window);
	}
	close_placement();
}

} // namespace

void space_placement_install(const SpacePlacementHooks &hooks) {
	g_hooks = hooks;
	g_installed = true;
	// g_generation stays as it is: a timer from before an uninstall must not
	// match a request made after the install.
	g_open = false;
	g_switched = false;
	g_switch_suppressed = false;
	g_last_recreate = -1e9;
	g_states = [NSMapTable weakToStrongObjectsMapTable];
}

void space_placement_uninstall() {
	g_installed = false;
	g_generation++;
	g_open = false;
	g_switched = false;
	g_switch_suppressed = false;
	g_hooks = SpacePlacementHooks();
	g_states = nil;
}

void space_placement_request() {
	if (!g_installed) {
		return;
	}
	const uint64_t generation = ++g_generation;
	g_open = true;
	for (double delay : kSpacePlacementAttempts) {
		g_hooks.after(delay, ^{
			attempt(generation);
		});
	}
	g_hooks.after(kSpacePlacementVerify, ^{
		verify(generation);
	});
}

bool space_placement_begin_switch() {
	if (!g_installed) {
		return false;
	}
	g_switch_suppressed = false; // a new window: the app asks for it now
	if (!g_switched && g_hooks.may_switch_to_accessory()) {
		g_switched = true;
		g_hooks.set_accessory(YES);
	}
	if (g_switched) {
		// Ends the switch once the new window is placed (or the placement
		// failed); the window requests one too when it joins all Spaces.
		space_placement_request();
	}
	return g_switched;
}

bool space_placement_switch_active() {
	return g_installed && g_switched;
}

void space_placement_drop_switch() {
	g_switched = false;
}

void space_placement_app_activated() {
	if (!g_installed) {
		return;
	}
	switch_back();
	if (g_open) {
		g_switch_suppressed = true;
	}
}

NSDictionary *space_placement_state(id window) {
	if (!g_installed || window == nil) {
		return nil;
	}
	NSDictionary *state = [g_states objectForKey:window];
	return state != nil ? [state copy] : @{ @"attempts" : @0, @"accessory_switch" : @NO, @"status" : @"idle" };
}

} // namespace vgd_macos
