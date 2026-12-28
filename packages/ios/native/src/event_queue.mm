#import "event_queue.h"

@interface VGIQueuedEvent : NSObject
@property(nonatomic, copy) NSString *type;
@property(nonatomic, copy) VGIEvent *event;
@property(nonatomic) BOOL reply;
@end

@implementation VGIQueuedEvent
@end

@implementation VGIEventQueue {
	NSUInteger _capacity;
	void (^_wake)(void);
	NSMutableArray<VGIQueuedEvent *> *_waiting;
	NSUInteger _dropped;
	BOOL _notified;
}

- (instancetype)initWithCapacity:(NSUInteger)capacity wake:(void (^)(void))wake {
	if ((self = [super init])) {
		_capacity = capacity;
		_wake = [wake copy];
		_waiting = [NSMutableArray new];
		_notified = YES;
	}
	return self;
}

- (void)add:(NSString *)type event:(VGIEvent *)event {
	[self put:type event:event reply:NO latestOnly:NO];
}

- (void)addLatest:(NSString *)type event:(VGIEvent *)event {
	[self put:type event:event reply:NO latestOnly:YES];
}

- (void)addReply:(NSString *)type event:(VGIEvent *)event {
	[self put:type event:event reply:YES latestOnly:NO];
}

- (void)put:(NSString *)type event:(VGIEvent *)event reply:(BOOL)reply latestOnly:(BOOL)latestOnly {
	VGIQueuedEvent *entry = [VGIQueuedEvent new];
	entry.type = type;
	entry.event = event;
	entry.reply = reply;
	BOOL wake;
	@synchronized(self) {
		if (latestOnly) {
			[self removeFirst:^BOOL(VGIQueuedEvent *other) { return !other.reply && [other.type isEqualToString:type]; }];
		}
		[_waiting addObject:entry];
		NSUInteger droppable = 0;
		for (VGIQueuedEvent *other in _waiting) {
			droppable += other.reply ? 0 : 1;
		}
		if (droppable > _capacity) {
			[self removeFirst:^BOOL(VGIQueuedEvent *other) { return !other.reply; }];
			_dropped++;
		}
		wake = !_notified;
		_notified = YES;
	}
	if (wake) {
		_wake();
	}
}

- (void)removeFirst:(BOOL (^)(VGIQueuedEvent *))matches {
	NSUInteger index = [_waiting indexOfObjectPassingTest:^BOOL(VGIQueuedEvent *entry, NSUInteger, BOOL *) { return matches(entry); }];
	if (index != NSNotFound) {
		[_waiting removeObjectAtIndex:index];
	}
}

- (NSDictionary *)take {
	@synchronized(self) {
		NSMutableArray *events = [NSMutableArray new];
		for (VGIQueuedEvent *entry in _waiting) {
			NSMutableDictionary *event = [entry.event mutableCopy];
			event[@"type"] = entry.type;
			[events addObject:event];
		}
		NSDictionary *batch = @{ @"events" : events, @"dropped" : @(_dropped) };
		[_waiting removeAllObjects];
		_dropped = 0;
		_notified = NO;
		return batch;
	}
}

@end
