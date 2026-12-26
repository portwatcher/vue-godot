// The decoder of Android with the streams that video_decoder.mm has written. scripts/test-decoder.mjs runs it on a device.
#include "decoder_cases.h"

struct Pixels {
	Bytes data;
};

Pixels *new_pixels(size_t size, uint8_t *&data) {
	Pixels *pixels = new Pixels{ Bytes(size) };
	data = pixels->data.data();
	return pixels;
}

void free_pixels(Pixels *pixels) {
	delete pixels;
}

static std::vector<Unit> read(FILE *file) {
	const auto next = [&] {
		uint32_t value = 0;
		if (fread(&value, sizeof(value), 1, file) != 1) {
			printf("FAILED: the file ends too early\n");
			exit(1);
		}
		return value;
	};
	std::vector<Unit> stream(next());
	for (Unit &unit : stream) {
		unit.resize(next());
		for (Bytes &part : unit) {
			part.resize(next());
			if (fread(part.data(), 1, part.size(), file) != part.size()) {
				exit(1);
			}
		}
	}
	return stream;
}

int main(int, char **names) {
	FILE *file = fopen(names[1], "rb");
	Streams streams;
	for (std::vector<Unit> *stream : { &streams.stream, &streams.other, &streams.large, &streams.huge }) {
		*stream = read(file);
	}
	fclose(file);
	run_cases(streams);
}
