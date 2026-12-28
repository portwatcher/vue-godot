#import "convert.h"

using namespace godot;

namespace vgi {

NSString *text(const String &value) {
	return [NSString stringWithUTF8String:value.utf8().get_data()] ?: @"";
}

String text(NSString *value) {
	return value ? String::utf8(value.UTF8String) : String();
}

Variant variant(id value) {
	if ([value isKindOfClass:NSString.class]) {
		return text((NSString *)value);
	}
	if ([value isKindOfClass:NSNumber.class]) {
		if (CFGetTypeID((__bridge CFTypeRef)value) == CFBooleanGetTypeID()) {
			return (bool)[value boolValue];
		}
		return CFNumberIsFloatType((__bridge CFNumberRef)value) ? Variant([value doubleValue]) : Variant((int64_t)[value longLongValue]);
	}
	if ([value isKindOfClass:NSData.class]) {
		NSData *data = value;
		PackedByteArray bytes;
		bytes.resize(data.length);
		if (data.length > 0) {
			memcpy(bytes.ptrw(), data.bytes, data.length);
		}
		return bytes;
	}
	if ([value isKindOfClass:NSArray.class]) {
		Array list;
		for (id entry in value) {
			list.append(variant(entry));
		}
		return list;
	}
	Dictionary fields;
	if ([value isKindOfClass:NSDictionary.class]) {
		for (NSString *key in value) {
			fields[text(key)] = variant(value[key]);
		}
	}
	return fields;
}

NSDictionary *options(const String &json) {
	NSData *data = [text(json) dataUsingEncoding:NSUTF8StringEncoding];
	id value = [NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
	return [value isKindOfClass:NSDictionary.class] ? value : @{};
}

} // namespace vgi
