#pragma once

#include <CoreFoundation/CoreFoundation.h>

#include <memory>
#include <string>
#include <type_traits>

/// Objects of Core Foundation that release themselves, and texts of it.
namespace core_foundation {

struct Release {
	void operator()(CFTypeRef object) const { CFRelease(object); }
};
template <typename T>
using Owned = std::unique_ptr<std::remove_pointer_t<T>, Release>;

inline Owned<CFStringRef> text_of(const std::string &text) {
	return Owned<CFStringRef>(CFStringCreateWithCString(nullptr, text.c_str(), kCFStringEncodingUTF8));
}

inline std::string text_of(CFStringRef text) {
	char out[256];
	return text != nullptr && CFStringGetCString(text, out, sizeof(out), kCFStringEncodingUTF8) ? out : std::string();
}

} // namespace core_foundation
