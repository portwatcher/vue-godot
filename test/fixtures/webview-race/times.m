// Loaded into the process that draws, with DYLD_INSERT_LIBRARIES: the app of Godot, and the graphics process of Blink. Both
// draw through Metal, so the same code tells for both when the graphics processor has finished a picture.
// `part <given> <finished>`: one piece of work. Metal gives the second time, on a thread of its own, so nobody waits for it.
// With RACE_PARTS=0 this is left out, to see what it costs.
#import "times.h"
#import <Metal/Metal.h>
#import <fcntl.h>
#import <objc/runtime.h>

static int file = -1;

void race_note(const char *kind, uint64_t first, uint64_t second) {
	if (file >= 0) {
		// One call, so lines of two threads do not mix.
		dprintf(file, "%s %llu %llu\n", kind, first, second);
	}
}

static void (*commit)(id, SEL);
static void commit_and_note(id<MTLCommandBuffer> part, SEL name) {
	const uint64_t given = race_uptime();
	[part addCompletedHandler:^(id<MTLCommandBuffer> done) {
		race_note("part", given, (uint64_t)(done.GPUEndTime * 1e9));
	}];
	commit(part, name);
}

__attribute__((constructor)) static void take_times(void) {
	const char *path = getenv("RACE_TIMES");
	if (!path) {
		return;
	}
	// Before the process loses the right to open files.
	file = open(path, O_WRONLY | O_CREAT | O_APPEND | O_CLOEXEC, 0644);
	const char *parts = getenv("RACE_PARTS");
	if (parts && !strcmp(parts, "0")) {
		return;
	}
	// The class that does the work depends on the graphics processor. OpenGL of macOS uses Metal too.
	id<MTLCommandQueue> queue = [MTLCreateSystemDefaultDevice() newCommandQueue];
	commit = (void *)method_setImplementation(class_getInstanceMethod(object_getClass([queue commandBuffer]), @selector(commit)), (IMP)commit_and_note);
}
