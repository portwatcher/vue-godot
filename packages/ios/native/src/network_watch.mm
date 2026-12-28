#import "network_watch.h"

#import <Network/Network.h>

/** iOS gives the first state at once after the start of the monitor. */
static const int64_t kFirstStateMs = 200;

@implementation VGINetworkWatch {
	VGIReport _report;
	nw_path_monitor_t _monitor;
	dispatch_semaphore_t _first;
	// Under @synchronized(self).
	VGIEvent *_state;
	BOOL _watching;
}

- (instancetype)initWithReport:(VGIReport)report {
	if ((self = [super init])) {
		_report = [report copy];
		_first = dispatch_semaphore_create(0);
		_monitor = nw_path_monitor_create();
		__weak VGINetworkWatch *weakSelf = self;
		nw_path_monitor_set_queue(_monitor, dispatch_queue_create("org.vuegodot.network", DISPATCH_QUEUE_SERIAL));
		nw_path_monitor_set_update_handler(_monitor, ^(nw_path_t path) { [weakSelf changed:path]; });
		nw_path_monitor_start(_monitor);
	}
	return self;
}

- (void)dealloc {
	nw_path_monitor_cancel(_monitor);
}

- (void)changed:(nw_path_t)path {
	BOOL online = nw_path_get_status(path) == nw_path_status_satisfied;
	NSString *type = !online									   ? @"none"
			: nw_path_uses_interface_type(path, nw_interface_type_wifi)	   ? @"wifi"
			: nw_path_uses_interface_type(path, nw_interface_type_cellular) ? @"cellular"
			: nw_path_uses_interface_type(path, nw_interface_type_wired)	   ? @"ethernet"
																			   : @"other";
	// iOS makes no test of its own that JavaScript could see.
	VGIEvent *now = @{ @"online" : @(online), @"validated" : @(online), @"metered" : @(nw_path_is_expensive(path)), @"network" : type };
	BOOL tells;
	BOOL first;
	@synchronized(self) {
		first = _state == nil;
		tells = _watching && ![now isEqualToDictionary:_state ?: @{}];
		_state = now;
	}
	if (first) {
		dispatch_semaphore_signal(_first);
	}
	if (tells) {
		_report(now);
	}
}

- (VGIEvent *)read {
	@synchronized(self) {
		if (_state) {
			return _state;
		}
	}
	dispatch_semaphore_wait(_first, dispatch_time(DISPATCH_TIME_NOW, kFirstStateMs * NSEC_PER_MSEC));
	dispatch_semaphore_signal(_first);
	@synchronized(self) {
		return _state ?: @{};
	}
}

- (void)watch:(BOOL)on {
	@synchronized(self) {
		_watching = on;
	}
}

@end
