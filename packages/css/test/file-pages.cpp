// Runs `native/src/file_pages.h` without Godot, for file-pages.test.mjs: `file-pages <file>` prints what it finds.
#include "../native/src/file_pages.h"

#include <fcntl.h>

#include <cstdio>
#include <cstdlib>
#include <fstream>
#include <iterator>
#include <string>
#include <vector>

int main(int count, char **words) {
	const int file = count > 1 ? open(words[1], O_RDONLY) : -1;
	const off_t size = file < 0 ? 0 : lseek(file, 0, SEEK_END);
	void *memory = nullptr;
	if (size <= 0 || posix_memalign(&memory, file_pages::page_size(), size_t(size) + 1) != 0) {
		return 1;
	}
	uint8_t *at = static_cast<uint8_t *>(memory);
	at[size] = 7;
	const bool shifted = file_pages::put(file, size_t(size), at + 1);
	const bool done = file_pages::put(file, size_t(size), at);
	close(file);
	std::ifstream stream(words[1], std::ios::binary);
	const std::vector<uint8_t> data((std::istreambuf_iterator<char>(stream)), std::istreambuf_iterator<char>());
	const bool same = std::equal(data.begin(), data.end(), at);
	at[0] = uint8_t(~at[0]);
	std::ifstream again(words[1], std::ios::binary);
	std::printf("shifted %d done %d same %d after %d file %d\n", shifted, done, same, at[size], again.get() == data[0]);
	return 0;
}
