// Values between Objective-C and Godot.
#pragma once

#import <Foundation/Foundation.h>

#include <godot_cpp/variant/variant.hpp>

namespace vgi {

NSString *text(const godot::String &value);
godot::String text(NSString *value);

/** Strings, numbers, booleans, data, arrays and dictionaries. */
godot::Variant variant(id value);

/** The options of a request, which JavaScript sends as JSON. */
NSDictionary *options(const godot::String &json);

} // namespace vgi
