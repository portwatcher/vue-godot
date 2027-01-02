// Finds files that an Android package holds without compression. No Godot in here, so that test/file-pages.cpp can run it.
#pragma once

#ifndef _WIN32

#include <unistd.h>

#include <algorithm>
#include <cstddef>
#include <cstdint>
#include <fstream>
#include <optional>
#include <string>
#include <vector>

namespace apk {

/// Where a package has the bytes of a file.
struct Place {
	uint64_t offset = 0;
	uint64_t size = 0;
};

/// The package of the app that runs. The system has the package in memory from the start, so it is in the list of mapped files.
inline std::string own_package() {
	std::string app;
	std::getline(std::ifstream("/proc/self/cmdline"), app, '\0');
	app = "/" + app.substr(0, app.find(':')) + "-";
	std::ifstream maps("/proc/self/maps");
	constexpr const char *BASE = "/base.apk";
	for (std::string line; std::getline(maps, line);) {
		const size_t start = line.find("/data/");
		const size_t end = line.rfind(BASE);
		if (start != std::string::npos && end != std::string::npos && line.find(app) != std::string::npos) {
			return line.substr(start, end - start) + BASE;
		}
	}
	return {};
}

inline uint64_t number(const std::vector<uint8_t> &bytes, size_t at, int length) {
	uint64_t out = 0;
	for (int i = length - 1; i >= 0; i--) {
		out = out << 8 | bytes[at + size_t(i)];
	}
	return out;
}

inline std::vector<uint8_t> part(int file, uint64_t offset, size_t size) {
	std::vector<uint8_t> out(size);
	size_t done = 0;
	while (done < size) {
		const ssize_t count = pread(file, out.data() + done, size - done, off_t(offset + done));
		if (count <= 0) {
			return {};
		}
		done += size_t(count);
	}
	return out;
}

/// Nothing if the package has no such file, or has it in a compressed form.
inline std::optional<Place> stored(int package, const std::string &name) {
	constexpr size_t END = 22, ENTRY = 46, LOCAL = 30;
	const off_t length = lseek(package, 0, SEEK_END);
	if (length < off_t(END)) {
		return std::nullopt;
	}
	// A comment can follow the last record.
	const size_t tail = size_t(std::min<uint64_t>(uint64_t(length), END + 0xFFFF));
	const std::vector<uint8_t> last = part(package, uint64_t(length) - tail, tail);
	size_t end = last.size() < END ? 0 : last.size() - END + 1;
	while (end > 0 && number(last, end - 1, 4) != 0x06054b50) {
		end--;
	}
	if (end == 0) {
		return std::nullopt;
	}
	const std::vector<uint8_t> list = part(package, number(last, end - 1 + 16, 4), size_t(number(last, end - 1 + 12, 4)));
	for (size_t at = 0; at + ENTRY <= list.size() && number(list, at, 4) == 0x02014b50;) {
		const size_t letters = size_t(number(list, at + 28, 2));
		const size_t next = at + ENTRY + letters + size_t(number(list, at + 30, 2)) + size_t(number(list, at + 32, 2));
		if (next > list.size()) {
			break;
		}
		if (letters == name.size() && std::equal(name.begin(), name.end(), list.begin() + ptrdiff_t(at + ENTRY))) {
			const uint64_t local = number(list, at + 42, 4);
			const std::vector<uint8_t> head = part(package, local, LOCAL);
			if (number(list, at + 10, 2) != 0 || head.empty() || number(head, 0, 4) != 0x04034b50) {
				return std::nullopt;
			}
			const Place out = { local + LOCAL + number(head, 26, 2) + number(head, 28, 2), number(list, at + 24, 4) };
			return out.offset + out.size <= uint64_t(length) ? std::optional(out) : std::nullopt;
		}
		at = next;
	}
	return std::nullopt;
}

} // namespace apk

#endif
