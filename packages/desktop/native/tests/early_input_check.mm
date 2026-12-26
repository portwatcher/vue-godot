// Checks native/src/macos/early_input.mm on the real run loop and event queue of AppKit, without a window on the screen. A
// stand-in runs the frames as Godot 4.8 does: an observer that sleeps at its end. Prints EARLY_INPUT {json}.
#import <AppKit/AppKit.h>

#include "../src/macos/early_input.h"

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
static useconds_t pause_us = 4000;
static void (^in_next_frame)(void) = nil;
static void (^before_next_frame)(void) = nil;
static void (^on_event)(NSInteger number) = nil;
static int updates = 0;

@interface CheckApplication : NSApplication
@end
@implementation CheckApplication
- (void)sendEvent:(NSEvent *)event {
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
		if (in_next_frame != nil) {
			void (^work)(void) = in_next_frame;
			in_next_frame = nil;
			work();
		}
		in_frame = false;
		usleep(pause_us);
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
	pause_us = 200;
	start();
	run_until(^{ return false; });
	const int first = frame;
	const uint64_t before = instructions();
	run_until(^{ return false; });
	const double cost = double(instructions() - before) / 1000 / (frame - first);
	pause_us = 4000;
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

int main() {
	@autoreleasepool {
		failures = [NSMutableArray array];
		check(!vgd_macos::early_input_install(had_frame), @"no install without an application object");
		[CheckApplication sharedApplication];
		[NSApp setActivationPolicy:NSApplicationActivationPolicyProhibited];
		[NSApp finishLaunching];

		// 0. The app starts before the first frame. Its code can run the run loop, and gets no event in the middle of its work.
		check(vgd_macos::early_input_install(had_frame, input_count), @"installed before the first frame");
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
		check(vgd_macos::early_input_install(had_frame, input_count) && vgd_macos::early_input_installed(), @"installed");
		check(vgd_macos::early_input_install(had_frame, input_count), @"install is idempotent");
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
		check(late_events(20) == 20, @"an event that is not counted takes the usual way");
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
		check(vgd_macos::early_input_install(had_frame, input_count), @"on again");
		check(late_events(20) == 0, @"on time after it was switched on again");

		NSDictionary *report = @{
			@"failures" : failures,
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
