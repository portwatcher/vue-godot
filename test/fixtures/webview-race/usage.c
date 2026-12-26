// Prints processor time, instructions, cycles and memory of processes as JSON: `usage <pid> [<pid> ...]`. `fastMs` is the time on
// the fast cores.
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
		struct rusage_info_v6 info;
		const int pid = atoi(pids[i]);
		if (proc_pid_rusage(pid, RUSAGE_INFO_V6, (rusage_info_t *)&info) != 0) {
			continue;
		}
		const double ms = (double)base.numer / base.denom / 1e6;
		printf("%s{\"pid\":%d,\"cpuMs\":%.3f,\"fastMs\":%.3f,\"instructions\":%llu,\"cycles\":%llu,\"footprintMb\":%.2f}",
				printed++ ? "," : "", pid, (double)(info.ri_user_time + info.ri_system_time) * ms,
				(double)(info.ri_user_ptime + info.ri_system_ptime) * ms, info.ri_instructions, info.ri_cycles,
				(double)info.ri_phys_footprint / 1048576);
	}
	printf("]\n");
	return 0;
}
