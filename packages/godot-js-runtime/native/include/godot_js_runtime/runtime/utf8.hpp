#ifndef GODOT_JS_RUNTIME_UTF8_HPP
#define GODOT_JS_RUNTIME_UTF8_HPP

#include <cstddef>
#include <cstdint>
#include <cstring>

namespace godot_js_runtime {

// As the Encoding standard of the Web counts it: no surrogates, no longer form
// than needed, nothing above U+10FFFF.
inline bool is_valid_utf8(const std::uint8_t *bytes, std::size_t size) {
	constexpr std::uint64_t HIGH_BITS = 0x8080808080808080U;
	std::size_t at = 0;
	while (at < size) {
		if (size - at >= sizeof(std::uint64_t)) {
			std::uint64_t word = 0;
			std::memcpy(&word, bytes + at, sizeof(word));
			if ((word & HIGH_BITS) == 0) {
				at += sizeof(word);
				continue;
			}
		}
		const std::uint8_t lead = bytes[at];
		if (lead < 0x80) {
			++at;
			continue;
		}
		std::size_t length = 0;
		std::uint8_t lowest = 0x80;
		std::uint8_t highest = 0xbf;
		if (lead >= 0xc2 && lead <= 0xdf) {
			length = 2;
		} else if (lead >= 0xe0 && lead <= 0xef) {
			length = 3;
			lowest = lead == 0xe0 ? 0xa0 : 0x80;
			highest = lead == 0xed ? 0x9f : 0xbf;
		} else if (lead >= 0xf0 && lead <= 0xf4) {
			length = 4;
			lowest = lead == 0xf0 ? 0x90 : 0x80;
			highest = lead == 0xf4 ? 0x8f : 0xbf;
		}
		if (length == 0 || size - at < length ||
				bytes[at + 1] < lowest || bytes[at + 1] > highest) {
			return false;
		}
		for (std::size_t next = 2; next < length; ++next) {
			if ((bytes[at + next] & 0xc0) != 0x80) {
				return false;
			}
		}
		at += length;
	}
	return true;
}

} // namespace godot_js_runtime

#endif // GODOT_JS_RUNTIME_UTF8_HPP
