// Gives memory the pages of a file. No Godot in here, so that test/file-pages.cpp can run it.
#pragma once

#ifndef _WIN32

#include <sys/mman.h>
#include <unistd.h>

#include <cstddef>
#include <cstdint>
#include <vector>

namespace file_pages {

inline size_t page_size() {
	return size_t(sysconf(_SC_PAGESIZE));
}

/// How far `at` is from the start of its page.
inline size_t shift_of(const uint8_t *at) {
	return size_t(reinterpret_cast<uintptr_t>(at) % page_size());
}

/// Puts a part of a file where `at` points, which is as far from the start of its page as `offset` is. Except for the first
/// and the last piece, the memory gets the pages of the file itself: the system reads them when they are needed, shares them
/// with other programs and can drop them. A later change of the memory does not reach the file. The memory must never go back
/// to an allocator, which would take the pages for its own.
inline bool put(int file, size_t offset, size_t size, uint8_t *at) {
	const size_t page = page_size();
	const size_t first = (page - offset % page) % page;
	const size_t whole = size < first ? 0 : (size - first) / page * page;
	uintptr_t address = reinterpret_cast<uintptr_t>(at) + first;
#ifdef __aarch64__
	// Android marks pointers in their top byte, which `mmap` does not accept.
	address &= 0x00FFFFFFFFFFFFFF;
#endif
	void *place = reinterpret_cast<void *>(address);
	if (shift_of(at) != offset % page || whole == 0 || mmap(place, whole, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_FIXED, file, off_t(offset + first)) != place) {
		return false;
	}
	const auto copy = [&](size_t from, size_t to) {
		while (from < to) {
			const ssize_t count = pread(file, at + from, to - from, off_t(offset + from));
			if (count <= 0) {
				return false;
			}
			from += size_t(count);
		}
		return true;
	};
	return copy(0, first) && copy(first + whole, size);
}

/// The start of a TrueType or OpenType font, which lists where each part of the font is, for a font that begins `by` bytes
/// later than its list. Thus the font can be at any place in a page. Empty for all other files.
inline std::vector<uint8_t> font_start(int file, size_t offset, size_t by) {
	constexpr size_t HEAD = 12, RECORD = 16, PLACE = 8;
	const auto read = [&](size_t size) {
		std::vector<uint8_t> out(size);
		return pread(file, out.data(), size, off_t(offset)) == ssize_t(size) ? out : std::vector<uint8_t>();
	};
	const auto number = [](const uint8_t *at) { return uint32_t(at[0]) << 24 | uint32_t(at[1]) << 16 | uint32_t(at[2]) << 8 | at[3]; };
	std::vector<uint8_t> out = read(HEAD);
	if (out.empty() || (number(out.data()) != 0x00010000 && number(out.data()) != 0x4F54544F)) {
		return {};
	}
	out = read(HEAD + RECORD * (size_t(out[4]) << 8 | out[5]));
	for (size_t at = HEAD + PLACE; at < out.size(); at += RECORD) {
		const uint32_t place = number(&out[at]) + uint32_t(by);
		for (size_t i = 0; i < 4; i++) {
			out[at + i] = uint8_t(place >> (24 - 8 * i));
		}
	}
	return out;
}

} // namespace file_pages

#endif
