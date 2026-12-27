// Times of one run, written as lines into the file that RACE_TIMES names: the kind and two times in nanoseconds of
// CLOCK_UPTIME_RAW. See `times.m`.
#include <stdint.h>
#include <time.h>

static inline uint64_t race_uptime(void) {
	return clock_gettime_nsec_np(CLOCK_UPTIME_RAW);
}
/** Does nothing when RACE_TIMES is not set. */
void race_note(const char *kind, uint64_t first, uint64_t second);
