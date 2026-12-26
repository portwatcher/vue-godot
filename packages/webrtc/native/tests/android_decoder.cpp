// The decoder of Android with the streams that video_decoder.mm has written. scripts/test-decoder.mjs runs it on a device.
#include "decoder_cases.h"
#include "plain_pixels.h"

#include <media/NdkMediaCodec.h>

/// So many of the next decoders does the system refuse. The linker gives each call of the first function to the second.
static int refusals = 0;
extern "C" {
media_status_t __real_AMediaCodec_configure(AMediaCodec *, const AMediaFormat *, ANativeWindow *, AMediaCrypto *, uint32_t);
media_status_t __wrap_AMediaCodec_configure(AMediaCodec *codec, const AMediaFormat *format, ANativeWindow *window, AMediaCrypto *crypto, uint32_t flags) {
	if (refusals > 0) {
		refusals--;
		return AMEDIA_ERROR_UNSUPPORTED;
	}
	return __real_AMediaCodec_configure(codec, format, window, crypto, flags);
}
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
	// First, as damaged units can make the app skip some decoders until it ends.
	for (const int count : { 1, 2, 3 }) {
		refusals = count;
		Player player;
		// The one without hardware keeps some pictures until more come.
		player.play(streams.stream);
		player.play(streams.stream);
		check(player.gives_most(20) && refusals == 0, "the system refuses some decoders");
	}
	{
		refusals = 100;
		Player player;
		player.play(streams.stream[0]);
		check(player.refused == 1 && refusals < 100, "the system refuses all of them");
		refusals = player.refused = 0;
		player.play(streams.stream);
		check(player.gives(20), "a stream after that");
	}
	run_cases(streams);
}
