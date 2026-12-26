// What the decoder of Android does when the system has no decoder for it, or refuses one. An emulator never does that, so
// this runs on the computer, with the functions in fake_android/.
#include "decoder_cases.h"
#include "plain_pixels.h"

#include <media/NdkMediaCodec.h>

#include <algorithm>

using fake::Answer;

static const Bytes SEQUENCE = { 0x67, 0x42, 0xc0, 0x1f, 0x8c, 0x8d, 0x40, 0x50, 0x1e, 0xd0, 0x0f, 0x08, 0x84, 0x6a };
static const Bytes PICTURE = { 0x68, 0xce, 0x3c, 0x80 };

static Bytes with_start(const Bytes &set) {
	Bytes data = { 0, 0, 0, 1 };
	data.insert(data.end(), set.begin(), set.end());
	return data;
}

/// The decoders of the app were these, one after the other, and each got the parameters of the stream.
static bool tried(const std::vector<std::pair<std::string, bool>> &expected) {
	return std::equal(fake::attempts.begin(), fake::attempts.end(), expected.begin(), expected.end(), [](const fake::Attempt &attempt, const auto &one) {
		return attempt.name == one.first && attempt.is_quick == one.second && attempt.sequence == with_start(SEQUENCE) && attempt.pictures == with_start(PICTURE);
	});
}

int main() {
	const std::vector<Unit> stream = { { SEQUENCE, PICTURE, { 0x65, 0x88, 0x84, 1 } }, { { 0x41, 0x9a, 0x24, 1 } }, { { 0x41, 0x9a, 0x44, 1 } } };
	const std::string software = "c2.android.avc.decoder", old = "OMX.google.h264.decoder";
	const auto play = [&](const char *what, const std::vector<std::pair<std::string, bool>> &expected, decltype(fake::answer) answer) {
		fake::answer = answer;
		fake::attempts.clear();
		{
			Player player;
			player.play(stream);
			check(player.gives(3) && tried(expected), what);
		}
		check(fake::living == 0, "and nothing is left of it");
	};
	play("the system has a decoder", { { "system", true } }, [](const std::string &, bool) { return Answer::WORKS; });
	play("the system refuses to be quick", { { "system", true }, { "system", false } }, [](const std::string &, bool is_quick) { return is_quick ? Answer::REFUSES : Answer::WORKS; });
	play("the system refuses its first decoder", { { "system", true }, { "system", false }, { software, true } }, [](const std::string &name, bool) { return name == "system" ? Answer::REFUSES : Answer::WORKS; });
	play("there is only an old one", { { old, true } }, [&](const std::string &name, bool) { return name == old ? Answer::WORKS : Answer::IS_MISSING; });
	{
		// Another app can have all of them for a time.
		fake::answer = [](const std::string &, bool) { return Answer::REFUSES; };
		Player player;
		player.play(stream[0]);
		check(player.refused == 1, "the system refuses all of them");
		fake::answer = [](const std::string &, bool) { return Answer::WORKS; };
		player.refused = 0;
		player.play(stream);
		check(player.gives(3), "a stream after that");
	}
	check(fake::living == 0 && late == 0, "nothing is left at the end");
}
