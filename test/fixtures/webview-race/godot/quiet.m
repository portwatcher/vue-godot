// Loaded into the exported app with DYLD_INSERT_LIBRARIES: it gets no icon in the Dock and does not come to the front.
// Godot asks for both at its start. It also draws when other windows cover it, as the browsers here do: without a picture the
// page would wait for ever.
// After the script has set RACE_COUNT in the environment, `OS.get_process_id()` gives the instructions that the calling thread has executed, in
// thousands: a script has no other way to them, and unlike the time they do not depend on the load of the computer.
#import <AppKit/AppKit.h>
#import <Carbon/Carbon.h>
#import <dlfcn.h>
#import <objc/runtime.h>

extern int thread_selfcounts(int type, void *buffer, size_t size);

static pid_t count_or_pid(void) {
	Dl_info caller;
	// Frameworks ask for the process too, and they need the true answer. Godot does at its start.
	if (getenv("RACE_COUNT") && dladdr(__builtin_return_address(0), &caller) && strncmp(caller.dli_fname, "/System/", 8) && strncmp(caller.dli_fname, "/usr/", 5)) {
		uint64_t count[2] = { 0, 0 }; // instructions, cycles
		thread_selfcounts(1, count, sizeof(count));
		return (pid_t)(count[0] / 1000);
	}
	return getpid();
}
__attribute__((used, section("__DATA,__interpose"))) static struct {
	const void *replacement, *original;
} process = { (const void *)count_or_pid, (const void *)getpid };

static BOOL (*set_policy)(id, SEL, NSApplicationActivationPolicy);

static BOOL stay_quiet(id app, SEL name, NSApplicationActivationPolicy policy) {
	return set_policy(app, name, NSApplicationActivationPolicyAccessory);
}
static void ignore(id app, SEL name, BOOL others) {
}

static NSWindowOcclusionState stay_visible(id window, SEL name) {
	return NSWindowOcclusionStateVisible;
}

static OSStatus stay_accessory(const ProcessSerialNumber *process, ProcessApplicationTransformState type) {
	return noErr;
}
__attribute__((used, section("__DATA,__interpose"))) static struct {
	const void *replacement, *original;
} transform = { (const void *)stay_accessory, (const void *)TransformProcessType };

__attribute__((constructor)) static void install(void) {
	set_policy = (void *)method_setImplementation(class_getInstanceMethod(NSApplication.class, @selector(setActivationPolicy:)), (IMP)stay_quiet);
	method_setImplementation(class_getInstanceMethod(NSApplication.class, @selector(activateIgnoringOtherApps:)), (IMP)ignore);
	method_setImplementation(class_getInstanceMethod(NSWindow.class, @selector(occlusionState)), (IMP)stay_visible);
}
