// Runs `native/src/font_collection.h` without Godot, for font-collection.test.mjs and scripts/fonts.mjs.
//
//   font-collection list <file>                         the faces, one JSON object for each line; `outlines` is a place
//   font-collection part <file> <name> <weight> <out>   writes the part with the best face, and says which one that is
//   font-collection break <file> <times>                reads the file with other bytes changed each time
#include "../native/src/font_collection.h"

#include <cstdio>
#include <fstream>
#include <random>

using namespace font_collection;

static Read reader_of(const std::vector<uint8_t> &data) {
	return [&data](uint64_t at, uint8_t *into, size_t size) {
		if (at > data.size() || size > data.size() - at) {
			return false;
		}
		std::copy_n(data.begin() + int64_t(at), size, into);
		return true;
	};
}

int main(int count, char **words) {
	const std::string job = count > 2 ? words[1] : "";
	std::ifstream file(count > 2 ? words[2] : "", std::ios::binary | std::ios::ate);
	std::vector<uint8_t> data(size_t(std::max(int64_t(file.tellg()), int64_t(0))));
	file.seekg(0).read(reinterpret_cast<char *>(data.data()), int64_t(data.size()));
	if (job == "break" && count == 4) {
		std::mt19937 random(1);
		int opened = 0, filled = 0;
		for (int i = 0; i < std::atoi(words[3]); i++) {
			std::vector<uint8_t> broken = data;
			// Most of the numbers are at the start of a file. Small and very large ones find other mistakes than random ones.
			for (uint32_t changes = 1 + random() % 4; changes > 0; changes--) {
				const uint8_t bytes[] = { 0, 1, 0x7F, 0x80, 0xFF, uint8_t(random()) };
				broken[random() % (random() % 2 ? broken.size() : std::min(broken.size(), size_t(600)))] = bytes[random() % 6];
			}
			if (random() % 4 == 0) {
				broken.resize(random() % broken.size());
			}
			const auto found = Collection::open(reader_of(broken), broken.size());
			opened += found ? 1 : 0;
			for (int face = 0; found && face < int(found->all().size()); face++) {
				const Part part = found->part_with(face);
				std::vector<uint8_t> out(part.size);
				filled += part.size > 0 && part.fill(reader_of(broken), out.data()) ? 1 : 0;
			}
		}
		std::printf("{\"opened\":%d,\"filled\":%d}\n", opened, filled);
		return 0;
	}
	const auto found = Collection::open(reader_of(data), data.size());
	if (!found) {
		std::puts("null");
		return 0;
	}
	if (job == "list") {
		for (const Face &face : found->all()) {
			std::printf("{\"family\":\"%s\",\"weight\":%d,\"outlines\":%u}\n", face.family.c_str(), face.weight, face.outlines().first);
		}
	} else if (job == "part" && count == 6) {
		const int face = found->best(words[3], std::atoi(words[4]));
		const Part part = found->part_with(face);
		std::vector<uint8_t> out(part.size);
		if (part.size > 0 && !part.fill(reader_of(data), out.data())) {
			return 1;
		}
		std::ofstream(words[5], std::ios::binary).write(reinterpret_cast<const char *>(out.data()), int64_t(out.size()));
		std::printf("{\"face\":%d,\"cost\":%d,\"first\":%d,\"size\":%u}\n", face, int(found->cost(face, words[3], std::atoi(words[4]))), part.first, part.size);
	}
	return 0;
}
