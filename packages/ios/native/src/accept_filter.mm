#import "accept_filter.h"

/** File systems allow 255. */
static const NSUInteger kMaxNameBytes = 200;

@implementation VGIAcceptFilter {
	NSArray<NSString *> *_entries;
	NSArray<NSString *> *_mimes;
}

- (instancetype)initWithList:(NSString *)accept {
	if ((self = [super init])) {
		NSMutableArray *entries = [NSMutableArray new];
		NSMutableArray *mimes = [NSMutableArray new];
		for (NSString *part in [accept.lowercaseString componentsSeparatedByString:@","]) {
			NSString *entry = [part stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet];
			if (entry.length > 0) {
				[entries addObject:entry];
				[mimes addObject:[entry hasPrefix:@"."] ? [VGIAcceptFilter mimeOfName:entry] : entry];
			}
		}
		_entries = entries;
		_mimes = mimes;
	}
	return self;
}

- (BOOL)takes:(NSString *)kind {
	for (NSString *mime in _mimes) {
		if ([mime hasPrefix:kind]) {
			return YES;
		}
	}
	return NO;
}

- (BOOL)takesImages {
	return [self takes:@"image/"];
}

- (BOOL)takesVideos {
	return [self takes:@"video/"];
}

- (BOOL)isVisualMedia {
	for (NSString *mime in _mimes) {
		if (![mime hasPrefix:@"image/"] && ![mime hasPrefix:@"video/"]) {
			return NO;
		}
	}
	return _mimes.count > 0;
}

- (NSArray<UTType *> *)types {
	NSMutableOrderedSet<UTType *> *types = [NSMutableOrderedSet new];
	for (NSString *entry in _entries) {
		UTType *type = nil;
		if ([entry hasPrefix:@"."]) {
			// A type without a name of its own when iOS does not know the extension.
			type = [UTType typeWithFilenameExtension:[entry substringFromIndex:1]];
		} else if ([entry isEqualToString:@"image/*"]) {
			type = UTTypeImage;
		} else if ([entry isEqualToString:@"video/*"]) {
			type = UTTypeMovie;
		} else if ([entry isEqualToString:@"audio/*"]) {
			type = UTTypeAudio;
		} else {
			type = [UTType typeWithMIMEType:entry];
		}
		[types addObject:type ?: UTTypeData];
	}
	return types.count > 0 ? types.array : @[ UTTypeData ];
}

- (BOOL)matches:(NSString *)name type:(NSString *)mime {
	NSString *file = name.lowercaseString;
	NSString *type = mime.lowercaseString;
	for (NSUInteger index = 0; index < _entries.count; index++) {
		NSString *entry = _entries[index];
		if ([entry isEqualToString:@"*/*"] || ([entry hasPrefix:@"."] && [file hasSuffix:entry])) {
			return YES;
		}
		if ([entry hasSuffix:@"/*"] ? [type hasPrefix:[entry substringToIndex:entry.length - 1]] : (type.length > 0 && [type isEqualToString:_mimes[index]])) {
			return YES;
		}
	}
	return _entries.count == 0;
}

+ (NSString *)mimeOfName:(NSString *)name {
	NSString *extension = ([name hasPrefix:@"."] ? [name substringFromIndex:1] : name.pathExtension).lowercaseString;
	// Browsers know these names of a JPEG; iOS does not.
	if ([@[ @"jfif", @"pjpeg", @"pjp" ] containsObject:extension]) {
		return @"image/jpeg";
	}
	return (extension.length > 0 ? [UTType typeWithFilenameExtension:extension].preferredMIMEType : nil) ?: @"";
}

+ (NSString *)safeFileName:(NSString *)name {
	NSString *last = [[name stringByReplacingOccurrencesOfString:@"\\" withString:@"/"] componentsSeparatedByString:@"/"].lastObject ?: @"";
	NSMutableCharacterSet *removed = [NSMutableCharacterSet characterSetWithCharactersInString:@":*?\"<>|"];
	[removed formUnionWithCharacterSet:NSCharacterSet.controlCharacterSet];
	NSString *plain = [[last componentsSeparatedByCharactersInSet:removed] componentsJoinedByString:@""];
	plain = [plain stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceCharacterSet];
	while ([plain hasPrefix:@"."]) {
		plain = [plain substringFromIndex:1];
	}
	if (plain.length == 0) {
		return @"file";
	}
	NSString *extension = plain.pathExtension.length > 0 && plain.pathExtension.length <= 16 ? [@"." stringByAppendingString:plain.pathExtension] : @"";
	NSString *stem = [plain substringToIndex:plain.length - extension.length];
	NSUInteger room = kMaxNameBytes - [extension lengthOfBytesUsingEncoding:NSUTF8StringEncoding];
	while ([stem lengthOfBytesUsingEncoding:NSUTF8StringEncoding] > room) {
		// Whole characters: some have several parts.
		stem = [stem substringToIndex:[stem rangeOfComposedCharacterSequenceAtIndex:stem.length - 1].location];
	}
	return [stem stringByAppendingString:extension];
}

@end
