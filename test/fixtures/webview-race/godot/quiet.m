// Loaded into the exported app with DYLD_INSERT_LIBRARIES: it gets no icon in the Dock and does not come to the front.
// Godot asks for both at its start. Nothing else changes.
#import <AppKit/AppKit.h>
#import <Carbon/Carbon.h>
#import <objc/runtime.h>

static BOOL (*set_policy)(id, SEL, NSApplicationActivationPolicy);

static BOOL stay_quiet(id app, SEL name, NSApplicationActivationPolicy policy) {
	return set_policy(app, name, NSApplicationActivationPolicyAccessory);
}
static void ignore(id app, SEL name, BOOL others) {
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
}
