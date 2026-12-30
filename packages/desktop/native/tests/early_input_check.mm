// Checks native/src/macos/early_input.mm on the real run loop and event queue of AppKit, without a window on the screen. A
// stand-in runs the frames as Godot 4.8 does: an observer that sleeps at its end. Prints EARLY_INPUT {json}.
#import <AppKit/AppKit.h>

#include "../src/macos/early_input.h"

#include <algorithm>
#include <atomic>
#include <libproc.h>
#include <pthread.h>
#include <vector>

static NSMutableArray *failures;
static void check(bool ok, NSString *name) {
	if (!ok) [failures addObject:name];
}

struct Taken {
	NSInteger number;
	int frame; // the frame before it
	bool in_frame;
	bool nested; // taken by a loop of its own, as a menu does
};
static std::vector<Taken> taken;
static int frame = 0;
static bool in_frame = false;
static double pause_s = 0.004;
static double tick = 0; // `target_ticks` of Godot
static double slept = 0; // seconds in the sleep of the stand-in
static int64_t frames_drawn = 0;
static bool draws = false; // each frame, not only one with a key
static std::vector<double> starts; // of the frames
static void (^in_next_frame)(void) = nil;
static void (^before_next_frame)(void) = nil;
static void (^on_event)(NSInteger number) = nil;
static int updates = 0;

static double uptime() { return double(clock_gettime_nsec_np(CLOCK_UPTIME_RAW)) / 1e9; }

static std::vector<double> received; // when the app got input
static bool changed = false; // a key changes the picture

@interface CheckApplication : NSApplication
@end
@implementation CheckApplication
- (void)sendEvent:(NSEvent *)event {
	// A key goes up here: one that goes down can beep.
	if (event.type == NSEventTypeKeyUp || event.type == NSEventTypeRightMouseUp || event.type == NSEventTypeMouseMoved || event.type == NSEventTypeScrollWheel) {
		received.push_back(uptime());
		changed = changed || event.type == NSEventTypeKeyUp;
	}
	if (event.type != NSEventTypeApplicationDefined || event.subtype != 7) {
		[super sendEvent:event];
		return;
	}
	taken.push_back({ event.data1, frame, in_frame, false });
	if (on_event != nil) on_event(event.data1);
}
- (void)updateWindows {
	updates++;
	[super updateWindows];
}
@end

static uint32_t inputs = 1;
static bool counted = true;
static uint32_t input_count() { return inputs; }
static bool had_frame() { return frame > 0; }

static void post(NSInteger number) {
	if (counted) inputs++;
	[NSApp postEvent:[NSEvent otherEventWithType:NSEventTypeApplicationDefined location:NSZeroPoint modifierFlags:0 timestamp:0 windowNumber:0 context:nil subtype:7 data1:number data2:0] atStart:NO];
}

// OS::add_frame_delay()
static void sleep_as_godot() {
	if (pause_s <= 0) return;
	tick += pause_s;
	double now = uptime();
	if (now < tick) {
		usleep(useconds_t((tick - now) * 1e6));
		slept += tick - now;
	}
	now = uptime();
	tick = std::min(std::max(tick, now - pause_s), now + pause_s);
}

// Godot's loop: one frame before the run loop sleeps, a plain sleep at its end, and no sleep of the run loop itself.
static void install_frames() {
	// The run loop has looked at its sources, and the frame did not start yet.
	CFRunLoopObserverRef gap = CFRunLoopObserverCreateWithHandler(kCFAllocatorDefault, kCFRunLoopBeforeWaiting, true, -2, ^(CFRunLoopObserverRef, CFRunLoopActivity) {
		if (before_next_frame != nil && !in_frame) {
			void (^work)(void) = before_next_frame;
			before_next_frame = nil;
			work();
		}
	});
	CFRunLoopAddObserver(CFRunLoopGetMain(), gap, kCFRunLoopCommonModes);
	CFRelease(gap);
	CFRunLoopObserverRef observer = CFRunLoopObserverCreateWithHandler(kCFAllocatorDefault, kCFRunLoopBeforeWaiting, true, 0, ^(CFRunLoopObserverRef, CFRunLoopActivity) {
		frame++;
		in_frame = true;
		starts.push_back(uptime());
		frames_drawn += draws || changed;
		changed = false;
		if (in_next_frame != nil) {
			void (^work)(void) = in_next_frame;
			in_next_frame = nil;
			work();
		}
		in_frame = false;
		sleep_as_godot();
		CFRunLoopWakeUp(CFRunLoopGetCurrent());
	});
	CFRunLoopAddObserver(CFRunLoopGetMain(), observer, kCFRunLoopCommonModes);
	CFRelease(observer);
}

// The loop of the app, as -[NSApplication run] has it, until the condition holds. At most two seconds.
static bool run_until(bool (^done)(void)) {
	NSDate *end = [NSDate dateWithTimeIntervalSinceNow:2];
	while (!done() && end.timeIntervalSinceNow > 0) {
		@autoreleasepool {
			NSEvent *event = [NSApp nextEventMatchingMask:NSEventMaskAny untilDate:[NSDate dateWithTimeIntervalSinceNow:0.02] inMode:NSDefaultRunLoopMode dequeue:YES];
			@try {
				if (event != nil) [NSApp sendEvent:event];
			} @catch (NSException *exception) {
				[NSApp reportException:exception];
			}
		}
	}
	return done();
}

static void start(void) {
	taken.clear();
	on_event = nil;
	in_next_frame = before_next_frame = nil;
}

static void in_background(void (^work)(void)) {
	dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INTERACTIVE, 0), work);
}

static uint64_t instructions() {
	rusage_info_v4 usage = {};
	proc_pid_rusage(getpid(), RUSAGE_INFO_V4, (rusage_info_t *)&usage);
	return usage.ri_instructions;
}

// Thousand instructions of the process for each frame in which nothing happens.
static double cost_at_rest() {
	pause_s = 0.0002;
	start();
	run_until(^{ return false; });
	const int first = frame;
	const uint64_t before = instructions();
	run_until(^{ return false; });
	const double cost = double(instructions() - before) / 1000 / (frame - first);
	pause_s = 0.004;
	return cost;
}

// Events that arrive right before a frame. How many of them wait until it is over?
static int late_events(int count) {
	start();
	int late = 0;
	for (int number = 0; number < count; number++) {
		__block int before = 0;
		before_next_frame = ^{
			before = frame;
			post(number);
		};
		if (!run_until(^{ return taken.size() > size_t(number); })) return -1;
		late += taken.back().frame > before;
	}
	return late;
}

// Another thread sleeps for 2 ms, again and again. Does the computer wake it in time while this works?
static bool is_in_time(void (^work)(void)) {
	static std::atomic<bool> over;
	over = false;
	__block double late = 0;
	dispatch_semaphore_t ended = dispatch_semaphore_create(0);
	dispatch_async(dispatch_get_global_queue(qos_class_main(), 0), ^{
		while (!over) {
			const double from = uptime();
			usleep(2000);
			late = std::max(late, uptime() - from - 0.002);
		}
		dispatch_semaphore_signal(ended);
	});
	work();
	over = true;
	dispatch_semaphore_wait(ended, DISPATCH_TIME_FOREVER);
	return late < 0.004;
}

// Input ends the pause of Godot. The times depend on what else the computer does, so each part has three tries, and one in which the
// computer was not in time does not count.
static NSMutableDictionary *measured;
static double lost = 0; // seconds in tries that do not count
static void check_times(NSString *name, bool (^passes)(NSMutableDictionary *report)) {
	NSMutableDictionary *report;
	__block bool ok = false;
	int tries = 0;
	while (!ok && tries < 3 && lost < 40) {
		NSMutableDictionary *now = report = [NSMutableDictionary dictionary];
		const double from = uptime();
		if (is_in_time(^{ ok = passes(now); })) {
			tries++;
		} else if (!ok) {
			lost += uptime() - from;
		}
	}
	if (!ok && tries < 3) {
		report = [NSMutableDictionary dictionaryWithObject:@"the computer is too busy" forKey:@"not checked"];
		ok = true;
	}
	measured[name] = report;
	check(ok, [NSString stringWithFormat:@"%@: %@", name, report]);
}

static void post_input(NSEventType type) {
	inputs++;
	NSEvent *event;
	if (type == NSEventTypeKeyUp) {
		event = [NSEvent keyEventWithType:type location:NSZeroPoint modifierFlags:0 timestamp:0 windowNumber:0 context:nil characters:@"a" charactersIgnoringModifiers:@"a" isARepeat:NO keyCode:0];
	} else if (type == NSEventTypeScrollWheel) {
		CGEventRef wheel = CGEventCreateScrollWheelEvent(nullptr, kCGScrollEventUnitPixel, 1, 3);
		event = [NSEvent eventWithCGEvent:wheel];
		CFRelease(wheel);
	} else {
		event = [NSEvent mouseEventWithType:type location:NSZeroPoint modifierFlags:0 timestamp:0 windowNumber:0 context:nil eventNumber:0 clickCount:1 pressure:0];
	}
	[NSApp postEvent:event atStart:NO];
}

static void run_for(double seconds) {
	const double end = uptime() + seconds;
	while (!run_until(^{ return uptime() >= end; }));
}

// Sends input from another thread, all 50 ms or so. How many milliseconds is it until the next frame starts, in the middle?
static double wait_of_input(NSEventType type, int count) {
	std::vector<double> times(count);
	std::vector<double> *posted = &times;
	start();
	run_for(0.12); // a new turn of the wheel
	received.clear();
	starts.clear();
	in_background(^{
		for (int number = 0; number < count; number++) {
			usleep(40000 + arc4random_uniform(20000));
			if (type == NSEventTypeScrollWheel) usleep(100000);
			(*posted)[number] = uptime();
			post_input(type);
		}
	});
	for (int i = 0; i < 10 && !run_until(^{ return received.size() >= size_t(count) && starts.back() >= received.back(); }); i++);
	if (received.size() != size_t(count)) return INFINITY;
	std::vector<double> waits;
	for (int number = 0; number < count; number++) {
		waits.push_back((*std::lower_bound(starts.begin(), starts.end(), received[number]) - times[number]) * 1000);
	}
	std::sort(waits.begin(), waits.end());
	return waits[count / 2];
}

struct Frames {
	double rate, longest, slept;
};
// Some frames, while another thread sends input.
static Frames frames_with(double gap, void (^send)(void)) {
	static std::atomic<bool> over;
	over = false;
	dispatch_semaphore_t ended = dispatch_semaphore_create(0);
	if (send != nil) {
		in_background(^{
			while (!over) {
				send();
				usleep(useconds_t(gap * 1e6));
			}
			dispatch_semaphore_signal(ended);
		});
	}
	start();
	run_for(0.2);
	starts.clear();
	const double slept_before = slept, from = uptime();
	run_for(0.8);
	const double time = uptime() - from;
	over = true;
	if (send != nil) dispatch_semaphore_wait(ended, DISPATCH_TIME_FOREVER);
	double longest = 0;
	for (size_t i = 1; i < starts.size(); i++) longest = std::max(longest, starts[i] - starts[i - 1]);
	return { starts.size() / time, longest * 1000, (slept - slept_before) / time };
}

static NSString *text(Frames frames) {
	return [NSString stringWithFormat:@"%.1f frames a second, the longest %.1f ms, %.0f %% in the sleep of Godot", frames.rate, frames.longest, frames.slept * 100];
}

static void check_pauses(vgd_macos::EarlyInputOptions without_pause) {
	__block vgd_macos::EarlyInputOptions options = without_pause;
	measured = [NSMutableDictionary dictionary];
	options.pause = [] { return pause_s; };
	options.frames_drawn = [] { return frames_drawn; };
	void (^switch_on)(void) = ^{
		check(vgd_macos::early_input_install(options) && vgd_macos::early_input_ends_pause(), @"installed with the pause");
		post_input(NSEventTypeKeyUp); // it waits only while the app gets events
		run_for(0.05);
	};

	// 1. Keys, buttons and the first turn of a wheel start the next frame at once. A move of the mouse does not.
	pause_s = 0.02;
	const struct {
		NSString *name;
		NSEventType type;
		bool ends;
	} inputs_with_names[] = {
		{ @"a key", NSEventTypeKeyUp, true },
		{ @"a button", NSEventTypeRightMouseUp, true },
		{ @"the first turn of a wheel", NSEventTypeScrollWheel, true },
		{ @"a move of the mouse", NSEventTypeMouseMoved, false },
	};
	for (const auto &input : inputs_with_names) {
		check_times(input.name, ^(NSMutableDictionary *report) {
			const double without = wait_of_input(input.type, 15);
			switch_on();
			const double with = wait_of_input(input.type, 15);
			vgd_macos::early_input_uninstall();
			report[@"ms until its frame"] = @(round(with * 10) / 10);
			report[@"without it"] = @(round(without * 10) / 10);
			return input.ends ? with < 3 : with > 3 && with < 20;
		});
	}

	// 2. The frames keep the rate of Godot. A picture that moves does not stand still for longer.
	const struct {
		NSString *name;
		double gap;
		void (^send)(void);
		bool draws, ends;
	} kinds[] = {
		{ @"frames at rest", 0, nil, false, false },
		{ @"frames with moves of the mouse", 0.003, ^{ post_input(NSEventTypeMouseMoved); }, false, false },
		{ @"frames with a wheel", 0.008, ^{ post_input(NSEventTypeScrollWheel); }, false, false },
		{ @"frames with more keys than frames", 0.005, ^{ post_input(NSEventTypeKeyUp); }, false, true },
		{ @"frames of a picture that moves", 0, nil, true, false },
		{ @"frames of a picture that moves, and keys", 0.13, ^{ post_input(NSEventTypeKeyUp); }, true, true },
	};
	for (const auto &kind : kinds) {
		check_times(kind.name, ^(NSMutableDictionary *report) {
			draws = kind.draws;
			const Frames without = frames_with(kind.gap, kind.send);
			switch_on();
			const Frames with = frames_with(kind.gap, kind.send);
			vgd_macos::early_input_uninstall();
			draws = false;
			report[@"with"] = text(with);
			report[@"without"] = text(without);
			if (with.rate > 51.5 || with.rate < without.rate * 0.95) return false;
			if (kind.draws && with.longest > without.longest + 8) return false;
			return kind.ends || with.slept < 0.1; // Godot sleeps after a frame that started early
		});
	}

	// 3. A key that Godot takes itself, in its frame, had its frame. The next one is not early.
	check_times(@"a key in a frame", ^(NSMutableDictionary *report) {
		switch_on();
		start();
		__block size_t with_key = 0;
		starts.clear();
		in_next_frame = ^{
			with_key = starts.size() - 1;
			post_input(NSEventTypeKeyUp);
			[NSApp sendEvent:[NSApp nextEventMatchingMask:NSEventMaskAny untilDate:[NSDate distantPast] inMode:NSDefaultRunLoopMode dequeue:YES]];
		};
		run_until(^{ return in_next_frame == nil && starts.size() > with_key + 1; });
		vgd_macos::early_input_uninstall();
		const double gap = starts[with_key + 1] - starts[with_key];
		report[@"ms until the next frame"] = @(round(gap * 1e4) / 10);
		return gap > 0.017;
	});

	// 4. An app that gets no events does what it did before.
	options.seconds_after_input = 0.1;
	check_times(@"frames some time after the last event", ^(NSMutableDictionary *report) {
		switch_on();
		run_for(0.2);
		const Frames later = frames_with(0, nil);
		vgd_macos::early_input_uninstall();
		report[@"with"] = text(later);
		return later.slept > 0.5;
	});
	options.seconds_after_input = 10;

	// 5. Other work of the main thread that comes in the pause is not later than with the sleep of Godot.
	pause_s = 0.05;
	check_times(@"other work, frames later", ^(NSMutableDictionary *report) {
		int later[2] = {};
		for (const bool on : { false, true }) {
			if (on) switch_on();
			for (int i = 0; i < 8; i++) {
				start();
				const int first = frame;
				run_until(^{ return frame > first; });
				__block int at_block = 0, at_timer = 0;
				const int from = frame;
				CFRunLoopTimerRef timer = CFRunLoopTimerCreateWithHandler(kCFAllocatorDefault, CFAbsoluteTimeGetCurrent() + 0.02, 0, 0, 0, ^(CFRunLoopTimerRef) { at_timer = frame; });
				CFRunLoopAddTimer(CFRunLoopGetMain(), timer, kCFRunLoopCommonModes);
				CFRelease(timer);
				in_background(^{
					usleep(15000);
					dispatch_async(dispatch_get_main_queue(), ^{ at_block = frame; });
				});
				run_until(^{ return at_block > 0 && at_timer > 0; });
				later[on] += at_block + at_timer - 2 * from;
			}
		}
		vgd_macos::early_input_uninstall();
		report[@"with"] = @(later[1]);
		report[@"without"] = @(later[0]);
		return later[1] <= later[0];
	});
	pause_s = 0.02;
	// 6. A key that comes in the middle of a frame starts the next one, although its wake-up can be over then. The loop of the app is
	// the one of Godot here: one that asks for events with a limit of time looks for them more often. This comes last, as other work
	// waits longer in `run_until` after it.
	check_times(@"keys that come in a frame", ^(NSMutableDictionary *report) {
		switch_on();
		start();
		received.clear();
		const int count = 40;
		__block std::vector<double> ends;
		__block int frames = 0;
		__block void (^work)(void) = nil;
		work = ^{
			if (frames++ % 2 == 0) {
				in_background(^{
					usleep(1000);
					post_input(NSEventTypeKeyUp);
				});
				usleep(4000);
				ends.push_back(uptime());
			}
			if (received.size() < size_t(count) - 1) {
				in_next_frame = work;
			} else {
				vgd_macos::early_input_uninstall();
				[NSApp stop:nil];
				post(1); // it stops after an event that it takes itself
			}
		};
		in_next_frame = work;
		[NSApp run];
		work = nil;
		int late = 0;
		for (size_t i = 0; i < received.size() && i < ends.size(); i++) late += received[i] - ends[i] > 0.008;
		report[@"late"] = @(late);
		report[@"of"] = @(received.size());
		return late == 0; // one can come in the middle of a look, but not in three tries
	});
	pause_s = 0.004;
}

// Events, menus, dialogs and windows. It is installed.
static void check_events(vgd_macos::EarlyInputOptions options) {
	// 2. All of them, each once, in their order, and outside of a frame.
	start();
	in_background(^{
		for (int number = 0; number < 600; number++) {
			post(number);
			if (number % 7 == 0) usleep(900);
		}
	});
	check(run_until(^{ return taken.size() >= 600; }), @"600 events arrive");
	run_until(^{ return false; });
	check(taken.size() == 600, [NSString stringWithFormat:@"%zu events for 600", taken.size()]);
	for (size_t index = 0; index < taken.size(); index++) {
		if (taken[index].number != NSInteger(index) || taken[index].in_frame) {
			check(false, [NSString stringWithFormat:@"event %zu is number %ld, in a frame: %d", index, long(taken[index].number), taken[index].in_frame]);
			break;
		}
	}

	// An event that macOS did not count takes the usual way. One that comes some frames after its number is on time.
	run_until(^{ return false; });
	counted = false;
	if (options.pause == nullptr) check(late_events(20) == 20, @"an event that is not counted takes the usual way");
	for (const int later : { 1, 5, 9 }) {
		start();
		inputs++;
		__block int then = 0;
		const int counted_at = frame;
		CFRunLoopObserverRef wait = CFRunLoopObserverCreateWithHandler(kCFAllocatorDefault, kCFRunLoopBeforeWaiting, true, -3, ^(CFRunLoopObserverRef, CFRunLoopActivity) {
			if (then != 0 || frame < counted_at + later) return;
			then = frame;
			post(later);
		});
		CFRunLoopAddObserver(CFRunLoopGetMain(), wait, kCFRunLoopDefaultMode);
		check(run_until(^{ return taken.size() == 1; }) && taken[0].frame == then, [NSString stringWithFormat:@"on time %d frames after it was counted", later]);
		CFRunLoopObserverInvalidate(wait);
		CFRelease(wait);
	}
	counted = true;

	// 3. A frame that runs the run loop gets no event in the middle of its work.
	start();
	__block bool ran = false;
	in_next_frame = ^{
		post(1);
		post(2);
		CFRunLoopRunInMode(kCFRunLoopDefaultMode, 0.03, false);
		ran = taken.empty();
	};
	check(run_until(^{ return taken.size() == 2; }), @"the events of a frame with a run loop arrive after it");
	check(ran && !taken[0].in_frame && !taken[1].in_frame, @"no event in a frame that runs the run loop");
	check(late_events(20) == 0, @"on time again after a run loop in a frame");

	// 4. Menus, dialogs and window edges take their events from modes of their own: nothing is taken from them, and the
	// frames go on. The event that opens one can come the early way and the usual one.
	for (NSRunLoopMode mode in @[ NSEventTrackingRunLoopMode, NSModalPanelRunLoopMode ]) {
		for (const bool early : { true, false }) {
			NSString *name = [NSString stringWithFormat:@"%@, opened %s", mode, early ? "early" : "the usual way"];
			start();
			__block int frames_inside = 0;
			on_event = ^(NSInteger number) {
				if (number != 0) return;
				const int first = frame;
				in_background(^{
					for (int inside = 1; inside <= 20; inside++) {
						usleep(3000);
						post(inside);
					}
				});
				NSDate *end = [NSDate dateWithTimeIntervalSinceNow:1];
				int own = 0;
				while (own < 20 && end.timeIntervalSinceNow > 0) {
					NSEvent *event = [NSApp nextEventMatchingMask:NSEventMaskAny untilDate:end inMode:mode dequeue:YES];
					if (event.type == NSEventTypeApplicationDefined && event.subtype == 7) {
						taken.push_back({ event.data1, frame, in_frame, true });
						own++;
					}
				}
				frames_inside = frame - first;
			};
			if (early) {
				before_next_frame = ^{ post(0); };
			} else {
				post(0);
			}
			check(run_until(^{ return taken.size() >= 21; }), [NSString stringWithFormat:@"%@: 21 events, got %zu", name, taken.size()]);
			int own = 0;
			for (const Taken &one : taken) own += one.nested;
			check(own == 20, [NSString stringWithFormat:@"%@: its loop got %d of 20 events", name, own]);
			check(frames_inside >= 3, [NSString stringWithFormat:@"%@: %d frames while it was open", name, frames_inside]);
			check(late_events(20) == 0, [NSString stringWithFormat:@"%@: on time again after it", name]);

			// An event right before a frame, and two in a frame whose code runs the run loop in the default mode. All are for the menu.
			start();
			__block bool ran = false;
			on_event = ^(NSInteger number) {
				if (number != 0) return;
				before_next_frame = ^{ post(1); };
				in_next_frame = ^{
					post(2);
					post(3);
					CFRunLoopRunInMode(kCFRunLoopDefaultMode, 0.03, false);
					ran = true;
				};
				NSDate *end = [NSDate dateWithTimeIntervalSinceNow:1];
				while (taken.size() < 4 && end.timeIntervalSinceNow > 0) {
					NSEvent *event = [NSApp nextEventMatchingMask:NSEventMaskAny untilDate:end inMode:mode dequeue:YES];
					if (event.type == NSEventTypeApplicationDefined && event.subtype == 7) taken.push_back({ event.data1, frame, in_frame, true });
				}
			};
			if (early) {
				before_next_frame = ^{ post(0); };
			} else {
				counted = false; // the usual way
				post(0);
				counted = true;
			}
			check(run_until(^{ return taken.size() >= 4; }) && ran, [NSString stringWithFormat:@"%@: 4 events, got %zu", name, taken.size()]);
			for (const Taken &one : taken) {
				check(!one.in_frame, [NSString stringWithFormat:@"%@: event %ld in a frame that runs the run loop", name, long(one.number)]);
				check(one.nested == (one.number != 0), [NSString stringWithFormat:@"%@: its loop gets event %ld", name, long(one.number)]);
			}
			check(late_events(20) == 0, [NSString stringWithFormat:@"%@: on time again after a run loop in its frame", name]);
		}
	}

	// The same with a loop in the default mode, as a call that waits for something has it.
	start();
	on_event = ^(NSInteger number) {
		if (number == 0) CFRunLoopRunInMode(kCFRunLoopDefaultMode, 0.03, false);
	};
	before_next_frame = ^{ post(0); };
	check(run_until(^{ return taken.size() == 1; }), @"an event that runs the run loop");
	check(late_events(20) == 0, @"on time again after an event that runs the run loop");

	// 5. An event closes the window that the next one is for.
	start();
	@autoreleasepool {
		__block NSWindow *window = [[NSWindow alloc] initWithContentRect:NSMakeRect(0, 0, 80, 80) styleMask:NSWindowStyleMaskBorderless backing:NSBackingStoreBuffered defer:NO];
		window.releasedWhenClosed = NO;
		on_event = ^(NSInteger number) {
			[window close];
			window = nil;
		};
		const NSInteger closed = window.windowNumber;
		before_next_frame = ^{
			post(0);
			[NSApp postEvent:[NSEvent mouseEventWithType:NSEventTypeLeftMouseDown location:NSMakePoint(9, 9) modifierFlags:0 timestamp:0 windowNumber:closed context:nil eventNumber:0 clickCount:1 pressure:1] atStart:NO];
			post(1);
		};
	}
	check(run_until(^{ return taken.size() == 2; }), @"events go on after a closed window");

	// 6. The windows get their update after events, and an event that fails does not stop the others.
	start();
	const int updates_before = updates;
	on_event = ^(NSInteger number) {
		if (number == 0) [NSException raise:@"check" format:@"an event that fails (expected in the log)"];
	};
	before_next_frame = ^{ post(0); post(1); };
	check(run_until(^{ return taken.size() == 2; }), @"an event after one that fails");
	run_until(^{ return updates > updates_before; });
	check(updates > updates_before, @"updateWindows after the events");

	// 7. An event can switch it off. The rest takes the usual way.
	start();
	on_event = ^(NSInteger number) {
		if (number == 0) vgd_macos::early_input_uninstall();
	};
	before_next_frame = ^{ for (int number = 0; number < 5; number++) post(number); };
	check(run_until(^{ return taken.size() == 5; }), @"events arrive after it was switched off");
	check(!vgd_macos::early_input_installed(), @"switched off");
	check(taken.size() == 5 && taken[1].frame > taken[0].frame, @"nothing is taken early after it was switched off");
	vgd_macos::early_input_uninstall();
	check(vgd_macos::early_input_install(options), @"on again");
	check(late_events(20) == 0, @"on time after it was switched on again");
}

int main() {
	@autoreleasepool {
		vgd_macos::EarlyInputOptions options;
		options.had_frame = had_frame;
		options.input_count = input_count;
		failures = [NSMutableArray array];
		check(!vgd_macos::early_input_install(options), @"no install without an application object");
		[CheckApplication sharedApplication];
		[NSApp setActivationPolicy:NSApplicationActivationPolicyProhibited];
		[NSApp finishLaunching];

		// 0. The app starts before the first frame. Its code can run the run loop, and gets no event in the middle of its work.
		check(vgd_macos::early_input_install(options), @"installed before the first frame");
		start();
		in_frame = true;
		post(1);
		CFRunLoopRunInMode(kCFRunLoopDefaultMode, 0.03, false);
		post(2);
		CFRunLoopRunInMode(kCFRunLoopDefaultMode, 0.03, false);
		in_frame = false;
		check(taken.empty(), @"no event while the app starts");
		install_frames();
		check(run_until(^{ return taken.size() == 2; }) && !taken[0].in_frame && !taken[1].in_frame, @"the events of the start arrive after it");
		run_until(^{ return frame > 0; });
		check(late_events(20) == 0, @"on time after the first frame");
		vgd_macos::early_input_uninstall();

		const int late_without = late_events(60);
		check(late_without == 60, [NSString stringWithFormat:@"without it, %d of 60 events wait for one more frame", late_without]);
		const double cost_without = cost_at_rest();
		check(vgd_macos::early_input_install(options) && vgd_macos::early_input_installed(), @"installed");
		check(vgd_macos::early_input_install(options), @"install is idempotent");
		const double cost_with = cost_at_rest();
		check(cost_with < cost_without + 8, [NSString stringWithFormat:@"%.1f thousand instructions for a frame at rest, %.1f without it", cost_with, cost_without]);
		const uint32_t inputs_before = inputs;
		inputs = 0;
		const double cost_uncounted = cost_at_rest();
		counted = false;
		check(late_events(20) == 0, @"it always looks when macOS does not count");
		counted = true;
		inputs = inputs_before;

		// 1. No event waits for a second frame.
		const int late_with = late_events(60);
		check(late_with == 0, [NSString stringWithFormat:@"%d of 60 events waited for one more frame", late_with]);

		start();
		__block int before = 0;
		before_next_frame = ^{
			before = frame;
			for (int number = 0; number < 5; number++) post(number);
		};
		check(run_until(^{ return taken.size() == 5; }) && taken.back().frame == before, @"five events at once come before the frame");

		check_events(options);

		vgd_macos::early_input_uninstall();
		check_pauses(options);
		// The same events with a pause that input ends.
		options.pause = [] { return pause_s; };
		options.frames_drawn = [] { return frames_drawn; };
		pause_s = 0.004;
		const size_t failures_before = failures.count;
		vgd_macos::early_input_install(options);
		post_input(NSEventTypeKeyUp);
		check_events(options);
		vgd_macos::early_input_uninstall();
		for (size_t index = failures_before; index < failures.count; index++) failures[index] = [@"input ends the pause: " stringByAppendingString:failures[index]];

		NSDictionary *report = @{
			@"failures" : failures,
			@"input_ends_the_pause" : measured,
			@"late_of_60_without" : @(late_without),
			@"late_of_60_with" : @(late_with),
			@"thousand_instructions_a_frame_without" : @(round(cost_without * 10) / 10),
			@"thousand_instructions_a_frame_with" : @(round(cost_with * 10) / 10),
			@"thousand_instructions_a_frame_that_looks" : @(round(cost_uncounted * 10) / 10),
		};
		NSData *json = [NSJSONSerialization dataWithJSONObject:report options:NSJSONWritingSortedKeys error:nil];
		printf("EARLY_INPUT %s\n", [[NSString alloc] initWithData:json encoding:NSUTF8StringEncoding].UTF8String);
	}
	return 0;
}
