// For accept-filter.test.mjs: `accept-filter <accept> [name type]...` prints what the filter says, as JSON.
#import "../native/src/accept_filter.h"

int main(int count, const char **arguments) {
	@autoreleasepool {
		VGIAcceptFilter *filter = [[VGIAcceptFilter alloc] initWithList:@(arguments[1])];
		NSMutableArray *matches = [NSMutableArray new];
		for (int index = 2; index + 1 < count; index += 2) {
			[matches addObject:@([filter matches:@(arguments[index]) type:@(arguments[index + 1])])];
		}
		NSDictionary *answer = @{ @"photos" : @(filter.isVisualMedia), @"images" : @(filter.takesImages), @"videos" : @(filter.takesVideos), @"matches" : matches };
		[NSFileHandle.fileHandleWithStandardOutput writeData:[NSJSONSerialization dataWithJSONObject:answer options:0 error:nil]];
	}
	return 0;
}
