#include "godot_js_runtime/runtime/execution_budget.hpp"

#if defined(__APPLE__)
#include <mach/mach_time.h>
#elif defined(_WIN32)
#include <windows.h>
#elif defined(__linux__) && !defined(__EMSCRIPTEN__)
#include <time.h>
#else
#include <chrono>
#endif

namespace godot_js_runtime {

// A coarse clock is enough: the limit is in milliseconds, and summing many
// short calls stays unbiased on average.
#if defined(__APPLE__)

// About 1 ns per reading (clock_gettime_nsec_np takes about 5 ns, which
// would add measurably to every binding call).
std::uint64_t ExecutionBudget::now_ticks() noexcept {
	return mach_approximate_time();
}

std::uint64_t ExecutionBudget::ticks_to_nanoseconds(std::uint64_t ticks) noexcept {
	static const mach_timebase_info_data_t timebase = [] {
		mach_timebase_info_data_t info{};
		if (mach_timebase_info(&info) != 0 || info.denom == 0) {
			info.numer = 1;
			info.denom = 1;
		}
		return info;
	}();
	return static_cast<std::uint64_t>(
			static_cast<long double>(ticks) * timebase.numer / timebase.denom);
}

#elif defined(_WIN32)

std::uint64_t ExecutionBudget::now_ticks() noexcept {
	return static_cast<std::uint64_t>(GetTickCount64());
}

std::uint64_t ExecutionBudget::ticks_to_nanoseconds(std::uint64_t ticks) noexcept {
	return ticks * 1000000ULL;
}

#elif defined(__linux__) && !defined(__EMSCRIPTEN__)

std::uint64_t ExecutionBudget::now_ticks() noexcept {
	timespec now{};
	clock_gettime(CLOCK_MONOTONIC_COARSE, &now);
	return static_cast<std::uint64_t>(now.tv_sec) * 1000000000ULL +
			static_cast<std::uint64_t>(now.tv_nsec);
}

std::uint64_t ExecutionBudget::ticks_to_nanoseconds(std::uint64_t ticks) noexcept {
	return ticks;
}

#else

std::uint64_t ExecutionBudget::now_ticks() noexcept {
	return static_cast<std::uint64_t>(
			std::chrono::duration_cast<std::chrono::nanoseconds>(
					std::chrono::steady_clock::now().time_since_epoch())
					.count());
}

std::uint64_t ExecutionBudget::ticks_to_nanoseconds(std::uint64_t ticks) noexcept {
	return ticks;
}

#endif

} // namespace godot_js_runtime
