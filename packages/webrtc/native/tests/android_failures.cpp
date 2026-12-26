// What the decoder of Android does when the system has no decoder for it, refuses one, or has one that gives no picture. An
// emulator never does that, so this runs on the computer, with the functions in fake_android/.
#include "decoder_cases.h"
#include "plain_pixels.h"

#include "../src/ways.h"

#include <media/NdkMediaCodec.h>
#include <sys/wait.h>
#include <unistd.h>

#include <algorithm>

using fake::Answer;
/// The name of a decoder, and whether it has to be quick.
using Tries = std::vector<std::pair<std::string, bool>>;

/// Pictures of 64 x 64.
static const Bytes SEQUENCE = { 0x67, 0x42, 0xc0, 0x1f, 0xda, 0x10, 0x99 };
static const Bytes PICTURE = { 0x68, 0xce, 0x3c, 0x80 };
static const std::string SYSTEM = "system", SOFTWARE = "c2.android.avc.decoder", OLD = "OMX.google.h264.decoder";
/// More than a decoder may keep.
static constexpr int LENGTH = 40;

static Bytes with_start(const Bytes &set) {
	Bytes data = { 0, 0, 0, 1 };
	data.insert(data.end(), set.begin(), set.end());
	return data;
}

static std::vector<Unit> make_stream() {
	std::vector<Unit> stream = { { SEQUENCE, PICTURE, { 0x65, 0x88, 0x84, 1 } } };
	while (stream.size() < LENGTH) {
		stream.push_back({ { 0x41, 0x9a, 0x24, 1 } });
	}
	return stream;
}
static const std::vector<Unit> stream = make_stream();

/// The decoders of the app were these since the last time, and each got the parameters of the stream.
static bool tried(const Tries &expected) {
	const bool is_right = std::equal(fake::attempts.begin(), fake::attempts.end(), expected.begin(), expected.end(), [](const fake::Attempt &attempt, const auto &one) {
		return attempt.name == one.first && attempt.is_quick == one.second && attempt.sequence == with_start(SEQUENCE) && attempt.pictures == with_start(PICTURE);
	});
	for (const fake::Attempt &attempt : fake::attempts) {
		if (!is_right) {
			printf("  %s%s\n", attempt.name.c_str(), attempt.is_quick ? ", quick" : "");
		}
	}
	fake::attempts.clear();
	return is_right;
}

/// As the core does it: a decoder that fails goes away, and the next key frame gets a new one. True when a decoder gave all
/// pictures.
static bool watch(int most) {
	for (int count = 0; count < most; count++) {
		VgwOutput output;
		void *decoder = system_decoder()->open(&output);
		for (const Unit &unit : stream) {
			Bytes data;
			for (const Bytes &part : unit) {
				const Bytes one = with_start(part);
				data.insert(data.end(), one.begin(), one.end());
			}
			if (output.failures || !system_decoder()->decode(decoder, data.data(), data.size(), 0)) {
				output.failures++;
				break;
			}
		}
		for (int wait = 0; wait < 300 && !output.failures && output.pictures < LENGTH; wait++) {
			std::this_thread::sleep_for(std::chrono::milliseconds(10));
		}
		system_decoder()->close(decoder);
		if (!output.failures && output.pictures == LENGTH) {
			return true;
		}
	}
	return false;
}

/// In a process of its own, as the app remembers what it has found out until it ends.
static void alone(const char *what, const std::function<bool()> &run) {
	fflush(stdout);
	const pid_t child = fork();
	if (child == 0) {
		const bool is_right = run() && fake::living == 0;
		fflush(stdout);
		_exit(is_right ? 0 : 1);
	}
	int status = 1;
	waitpid(child, &status, 0);
	printf("%s %s\n", status == 0 ? "ok" : "FAILED", what);
	if (status != 0) {
		exit(1);
	}
}

static void always(decltype(fake::answer) answer) {
	std::lock_guard<std::mutex> hold(fake::lock);
	fake::answer = answer;
}

int main() {
	const auto works = [](const std::string &, bool) { return Answer::WORKS; };
	const auto refuses = [](const std::string &, bool) { return Answer::REFUSES; };
	const auto breaks = [](const std::string &, bool) { return Answer::BREAKS; };

	alone("the system has a decoder", [&] {
		return watch(1) && tried({ { SYSTEM, true } });
	});
	alone("the system refuses to be quick", [&] {
		always([](const std::string &, bool is_quick) { return is_quick ? Answer::REFUSES : Answer::WORKS; });
		return watch(1) && tried({ { SYSTEM, true }, { SYSTEM, false } });
	});
	alone("the system refuses its first decoder, and has it later", [&] {
		always([](const std::string &name, bool) { return name == SYSTEM ? Answer::REFUSES : Answer::WORKS; });
		const bool is_right = watch(3) && tried({ { SYSTEM, true }, { SYSTEM, false }, { SOFTWARE, true } });
		always(works);
		return watch(1) && tried({ { SYSTEM, true } }) && is_right;
	});
	alone("there is only an old one", [&] {
		always([](const std::string &name, bool) { return name == OLD ? Answer::WORKS : Answer::IS_MISSING; });
		return watch(1) && tried({ { OLD, true } });
	});
	alone("the system refuses all of them, and has them later", [&] {
		// Another app can have all of them for a time.
		always(refuses);
		const bool is_right = !watch(1) && tried({ { SYSTEM, true }, { SYSTEM, false }, { SOFTWARE, true }, { SOFTWARE, false }, { OLD, true }, { OLD, false } });
		always(works);
		return watch(1) && tried({ { SYSTEM, true } }) && is_right;
	});

	for (const Answer nothing : { Answer::IS_SILENT, Answer::BREAKS }) {
		const std::string how = nothing == Answer::BREAKS ? " has errors" : " says nothing";
		alone(("a decoder that has to be quick" + how).c_str(), [&] {
			always([&](const std::string &, bool is_quick) { return is_quick ? nothing : Answer::WORKS; });
			const bool is_right = watch(3) && tried({ { SYSTEM, true }, { SYSTEM, true }, { SYSTEM, false } });
			// Not again, also when it would work now.
			always(works);
			return watch(1) && tried({ { SYSTEM, false } }) && is_right;
		});
		alone(("the first decoder of the system" + how).c_str(), [&] {
			always([&](const std::string &name, bool) { return name == SYSTEM ? nothing : Answer::WORKS; });
			const bool is_right = watch(5) && tried({ { SYSTEM, true }, { SYSTEM, true }, { SYSTEM, false }, { SYSTEM, false }, { SOFTWARE, true } });
			return watch(1) && tried({ { SOFTWARE, true } }) && is_right;
		});
		alone(("two streams at the same time, and the first decoder" + how).c_str(), [&] {
			always([&](const std::string &name, bool) { return name == SYSTEM ? nothing : Answer::WORKS; });
			bool has_other = false;
			std::thread other([&] { has_other = watch(5); });
			const bool has_one = watch(5);
			other.join();
			// Twice for each of both ways, and once more when the other stream was already at it.
			const auto count = std::count_if(fake::attempts.begin(), fake::attempts.end(), [](const fake::Attempt &attempt) { return attempt.name == SYSTEM; });
			fake::attempts.clear();
			return has_one && has_other && count >= 4 && count <= 6 && watch(1) && tried({ { SOFTWARE, true } });
		});
	}
	alone("one failure is not enough", [&] {
		int count = 0;
		always([&](const std::string &, bool) { return count++ % 4 == 1 ? Answer::BREAKS : Answer::WORKS; });
		for (int round = 0; round < 5; round++) {
			if (!watch(2) || !tried({ { SYSTEM, true }, { SYSTEM, true } })) {
				return false;
			}
		}
		return true;
	});
	alone("a damaged stream is not the fault of the decoders", [&] {
		always(breaks);
		const Tries all = { { SYSTEM, true }, { SYSTEM, true }, { SYSTEM, false }, { SYSTEM, false }, { SOFTWARE, true }, { SOFTWARE, true }, { SOFTWARE, false }, { SOFTWARE, false }, { OLD, true }, { OLD, true }, { OLD, false }, { OLD, false } };
		const bool is_right = !watch(13) && tried(all);
		always(works);
		return watch(1) && tried({ { SYSTEM, true } }) && is_right;
	});
	alone("a stream that ends before its first picture says nothing", [&] {
		always([](const std::string &, bool) { return Answer::IS_SILENT; });
		for (int round = 0; round < 5; round++) {
			Player player;
			player.play(stream[0]);
		}
		always(works);
		fake::attempts.clear();
		return watch(1) && tried({ { SYSTEM, true } });
	});
	alone("many streams find it out together", [] {
		for (int round = 0; round < 500; round++) {
			Ways ways(3);
			std::vector<std::thread> threads;
			std::atomic<int> none = 0;
			for (int count = 0; count < 4; count++) {
				threads.emplace_back([&] {
					size_t way;
					while ((way = ways.next(0)) < 2) {
						ways.gave_none(way);
						none++;
					}
					ways.gave_picture(way);
				});
			}
			for (std::thread &thread : threads) {
				thread.join();
			}
			ways.start_again();
			if (ways.next(0) != 2 || none < 4 || none > 10) {
				return false;
			}
		}
		return true;
	});
}
