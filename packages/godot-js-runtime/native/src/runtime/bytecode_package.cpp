#include "godot_js_runtime/runtime/bytecode_package.hpp"

#include <array>
#include <cstdint>
#include <cstring>

#include "quickjs.h"

#ifndef GODOT_JS_RUNTIME_QUICKJS_COMMIT
#error "GODOT_JS_RUNTIME_QUICKJS_COMMIT must name the pinned QuickJS-ng commit"
#endif

// The build passes the commit without quotes, which every shell keeps.
#define GODOT_JS_RUNTIME_TEXT(value) #value
#define GODOT_JS_RUNTIME_EXPANDED_TEXT(value) GODOT_JS_RUNTIME_TEXT(value)

namespace godot_js_runtime {

namespace {

struct HeaderLine {
	std::string text;
	const char *mismatch;
};

// Finds changed or damaged contents. It does not protect against an attacker,
// who could compute it again.
std::uint64_t content_hash(std::string_view text) noexcept {
	constexpr std::uint64_t prime = 0x9e3779b97f4a7c15ULL;
	std::uint64_t hash = text.size() * prime;
	const auto mix = [&hash](std::uint64_t word) {
		hash = (hash ^ word) * prime;
		hash ^= hash >> 32U;
	};
	std::size_t offset = 0;
	for (; offset + sizeof(std::uint64_t) <= text.size(); offset += sizeof(std::uint64_t)) {
		std::uint64_t word = 0;
		std::memcpy(&word, text.data() + offset, sizeof(word));
		mix(word);
	}
	std::uint64_t tail = 0;
	std::memcpy(&tail, text.data() + offset, text.size() - offset);
	mix(tail);
	return hash;
}

std::array<HeaderLine, 4> header_lines(const std::string &path, const std::string &source) {
	return { {
			{ "godot-js-runtime-bytecode 1\n", "it is not a bytecode file that this runtime knows" },
			{ std::string("engine quickjs-ng ") + JS_GetVersion() + " " +
							GODOT_JS_RUNTIME_EXPANDED_TEXT(GODOT_JS_RUNTIME_QUICKJS_COMMIT) + "\n",
					"it was made with another JavaScript engine version" },
			{ "path " + path + "\n", "it was made for another path" },
			{ "source " + std::to_string(source.size()) + " " +
							std::to_string(content_hash(source)) + "\n",
					"the source has changed since it was made" },
	} };
}

std::string payload_line(std::string_view payload) {
	return "payload " + std::to_string(payload.size()) + " " +
			std::to_string(content_hash(payload));
}

constexpr std::string_view HEADER_END = "\n\n";

} // namespace

std::string pack_bytecode(
		const std::string &path,
		const std::string &source,
		std::string_view payload) {
	std::string package;
	for (const HeaderLine &line : header_lines(path, source)) {
		package += line.text;
	}
	package += payload_line(payload);
	package += HEADER_END;
	package += payload;
	return package;
}

bool open_bytecode_package(
		std::string_view contents,
		const std::string &path,
		const std::string &source,
		std::string_view &payload,
		std::string &reason) {
	for (const HeaderLine &line : header_lines(path, source)) {
		if (contents.substr(0, line.text.size()) != line.text) {
			reason = line.mismatch;
			return false;
		}
		contents.remove_prefix(line.text.size());
	}
	const std::size_t end = contents.find(HEADER_END);
	if (end != std::string_view::npos) {
		payload = contents.substr(end + HEADER_END.size());
		if (contents.substr(0, end) == payload_line(payload)) {
			return true;
		}
	}
	reason = "it is incomplete or damaged";
	return false;
}

} // namespace godot_js_runtime
