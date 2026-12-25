// Prints processor time, instructions and memory of processes as JSON: `usage <pid> [<pid> ...]`.
#include <libproc.h>
#include <mach/mach_time.h>
#include <stdio.h>
#include <stdlib.h>
#include <sys/resource.h>

int main(int count, char **pids) {
	mach_timebase_info_data_t base;
	mach_timebase_info(&base);
	printf("[");
	for (int i = 1, printed = 0; i < count; i++) {
		struct rusage_info_v4 info;
		const int pid = atoi(pids[i]);
		if (proc_pid_rusage(pid, RUSAGE_INFO_V4, (rusage_info_t *)&info) != 0) {
			continue;
		}
		const double ticks = (double)(info.ri_user_time + info.ri_system_time);
		printf("%s{\"pid\":%d,\"cpuMs\":%.3f,\"instructions\":%llu,\"footprintMb\":%.2f}", printed++ ? "," : "", pid,
				ticks * base.numer / base.denom / 1e6, info.ri_instructions, (double)info.ri_phys_footprint / 1048576);
	}
	printf("]\n");
	return 0;
}
