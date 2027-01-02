// Gives memory the pages of a file. No Godot in here, so that test/file-pages.cpp can run it.
#pragma once

#ifndef _WIN32

#include <sys/mman.h>
#include <unistd.h>

#include <cstddef>
#include <cstdint>

namespace file_pages {

inline size_t page_size() {
	return size_t(sysconf(_SC_PAGESIZE));
}

/// How far `at` is from the start of its page.
inline size_t shift_of(const uint8_t *at) {
	return size_t(reinterpret_cast<uintptr_t>(at) % page_size());
}

/// Puts a file where `at` points, which is the start of a page. All but the last piece are pages of the file itself: the
/// system reads them when they are needed, shares them with other programs and can drop them. A later change of the memory
/// does not reach the file. The memory must never go back to an allocator, which would take the pages for its own.
inline bool put(int file, size_t size, uint8_t *at) {
	const size_t whole = size / page_size() * page_size();
	uintptr_t address = reinterpret_cast<uintptr_t>(at);
#ifdef __aarch64__
	// Android marks pointers in their top byte, which `mmap` does not accept.
	address &= 0x00FFFFFFFFFFFFFF;
#endif
	void *place = reinterpret_cast<void *>(address);
	if (shift_of(at) != 0 || whole == 0 || mmap(place, whole, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_FIXED, file, 0) != place) {
		return false;
	}
	for (size_t done = whole; done < size;) {
		const ssize_t count = pread(file, at + done, size - done, off_t(done));
		if (count <= 0) {
			return false;
		}
		done += size_t(count);
	}
	return true;
}

} // namespace file_pages

#endif
