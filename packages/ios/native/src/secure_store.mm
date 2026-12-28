#import "secure_store.h"

#import <Security/Security.h>

@implementation VGISecureStore {
	NSMutableSet<NSString *> *_ready;
}

- (instancetype)init {
	if ((self = [super init])) {
		_ready = [NSMutableSet new];
	}
	return self;
}

static NSString *serviceOf(NSString *store) {
	return [@"vuegodot." stringByAppendingString:store];
}

/** The Keychain keeps the items of an app that was removed. A new installation starts without them, as on other systems. */
- (void)prepare:(NSString *)store {
	if ([_ready containsObject:store]) {
		return;
	}
	[_ready addObject:store];
	NSUserDefaults *settings = NSUserDefaults.standardUserDefaults;
	NSString *mark = [serviceOf(store) stringByAppendingString:@".installed"];
	if ([settings boolForKey:mark]) {
		return;
	}
	OSStatus status = SecItemDelete((__bridge CFDictionaryRef) @{ (id)kSecClass : (id)kSecClassGenericPassword, (id)kSecAttrService : serviceOf(store) });
	if (status == errSecSuccess || status == errSecItemNotFound) {
		[settings setBool:YES forKey:mark];
	}
}

- (VGIEvent *)run:(NSString *)operation store:(NSString *)store item:(NSString *)item value:(NSString *)value {
	@synchronized(self) {
		[self prepare:store];
		NSDictionary *query = @{
			(id)kSecClass : (id)kSecClassGenericPassword,
			(id)kSecAttrService : serviceOf(store),
			(id)kSecAttrAccount : item,
		};
		if ([operation isEqualToString:@"read"]) {
			return [self read:query];
		}
		OSStatus status = [operation isEqualToString:@"write"] ? [self write:query value:value] : SecItemDelete((__bridge CFDictionaryRef)query);
		return status == errSecSuccess || status == errSecItemNotFound ? @{ @"ok" : @YES, @"found" : @NO, @"value" : @"" } : [self failure:status];
	}
}

- (VGIEvent *)read:(NSDictionary *)item {
	NSMutableDictionary *query = [item mutableCopy];
	query[(id)kSecReturnData] = @YES;
	CFTypeRef result = nullptr;
	OSStatus status = SecItemCopyMatching((__bridge CFDictionaryRef)query, &result);
	if (status == errSecItemNotFound) {
		return @{ @"ok" : @YES, @"found" : @NO, @"value" : @"" };
	}
	NSData *data = CFBridgingRelease(result);
	NSString *value = data ? [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding] : nil;
	if (status != errSecSuccess || !value) {
		return [self failure:status];
	}
	return @{ @"ok" : @YES, @"found" : @YES, @"value" : value };
}

- (OSStatus)write:(NSDictionary *)item value:(NSString *)value {
	NSDictionary *content = @{
		(id)kSecValueData : [value dataUsingEncoding:NSUTF8StringEncoding],
		(id)kSecAttrAccessible : (id)kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
	};
	OSStatus status = SecItemUpdate((__bridge CFDictionaryRef)item, (__bridge CFDictionaryRef)content);
	if (status != errSecItemNotFound) {
		return status;
	}
	NSMutableDictionary *added = [item mutableCopy];
	[added addEntriesFromDictionary:content];
	return SecItemAdd((__bridge CFDictionaryRef)added, nullptr);
}

- (VGIEvent *)failure:(OSStatus)status {
	NSString *message = CFBridgingRelease(SecCopyErrorMessageString(status, nullptr)) ?: @"The item is damaged.";
	return @{
		@"ok" : @NO,
		@"reason" : status == errSecInteractionNotAllowed ? @"locked" : @"failed",
		@"error" : [NSString stringWithFormat:@"%@ (%d)", message, (int)status],
	};
}

@end
