#ifndef GODOT_JS_RUNTIME_CALL_BOUNDARY_HPP
#define GODOT_JS_RUNTIME_CALL_BOUNDARY_HPP

namespace godot_js_runtime {

// Told about each call from Godot into JavaScript. When the outermost call
// ends, no JavaScript is on the stack, and the Promise jobs may run.
class JavaScriptCallBoundary {
public:
	virtual ~JavaScriptCallBoundary() = default;
	virtual void enter_call() noexcept = 0;
	virtual void leave_call() noexcept = 0;
};

// Marks one call from Godot into JavaScript (no-op without a boundary). It
// must end after the call converted its result, because Promise jobs can run
// when it ends.
class JavaScriptCallScope {
public:
	explicit JavaScriptCallScope(JavaScriptCallBoundary *boundary) noexcept :
			boundary(boundary) {
		if (boundary != nullptr) {
			boundary->enter_call();
		}
	}

	~JavaScriptCallScope() {
		if (boundary != nullptr) {
			boundary->leave_call();
		}
	}

	JavaScriptCallScope(const JavaScriptCallScope &) = delete;
	JavaScriptCallScope &operator=(const JavaScriptCallScope &) = delete;

private:
	JavaScriptCallBoundary *boundary;
};

} // namespace godot_js_runtime

#endif // GODOT_JS_RUNTIME_CALL_BOUNDARY_HPP
