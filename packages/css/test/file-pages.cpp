// Runs `native/src/file_pages.h` and `native/src/apk.h` without Godot, for file-pages.test.mjs: `file-pages <file>` prints what
// it finds, and `file-pages <package> <name> <copy>` writes the font `name` of a package to `copy` as it is in memory.
#include "../native/src/apk.h"
#include "../native/src/file_pages.h"

#include <fcntl.h>

#include <cstdio>
#include <cstdlib>
#include <fstream>
#include <iterator>
#include <string>
#include <vector>

static int font(const char *package, const char *name, const char *copy) {
	const int file = open(package, O_RDONLY);
	const std::optional<apk::Place> place = apk::stored(file, name);
	if (!place) {
		std::printf("no file without compression\n");
		return 0;
	}
	const size_t start = file_pages::font_start(file, place->offset, 0).size();
	const size_t page = file_pages::page_size();
	void *pages = nullptr;
	if (posix_memalign(&pages, page, start + page + place->size) != 0) {
		return 1;
	}
	uint8_t *bytes = static_cast<uint8_t *>(pages);
	const size_t inside = start + (place->offset + page - start) % page;
	const bool done = file_pages::put(file, place->offset, place->size, bytes + inside);
	const std::vector<uint8_t> head = file_pages::font_start(file, place->offset, inside);
	std::copy(head.begin(), head.end(), bytes);
	std::ofstream(copy, std::ios::binary).write(reinterpret_cast<const char *>(bytes), std::streamsize(inside + place->size));
	std::printf("offset %d done %d at %d start %d\n", int(place->offset), done, int(inside), int(start));
	return 0;
}

int main(int count, char **words) {
	if (count > 3) {
		return font(words[1], words[2], words[3]);
	}
	const int file = count > 1 ? open(words[1], O_RDONLY) : -1;
	const off_t size = file < 0 ? 0 : lseek(file, 0, SEEK_END);
	void *memory = nullptr;
	if (size <= 0 || posix_memalign(&memory, file_pages::page_size(), size_t(size) + 1) != 0) {
		return 1;
	}
	uint8_t *at = static_cast<uint8_t *>(memory);
	at[size] = 7;
	const bool shifted = file_pages::put(file, 0, size_t(size), at + 1);
	const bool done = file_pages::put(file, 0, size_t(size), at);
	close(file);
	std::ifstream stream(words[1], std::ios::binary);
	const std::vector<uint8_t> data((std::istreambuf_iterator<char>(stream)), std::istreambuf_iterator<char>());
	const bool same = std::equal(data.begin(), data.end(), at);
	at[0] = uint8_t(~at[0]);
	std::ifstream again(words[1], std::ios::binary);
	std::printf("shifted %d done %d same %d after %d file %d\n", shifted, done, same, at[size], again.get() == data[0]);
	return 0;
}
