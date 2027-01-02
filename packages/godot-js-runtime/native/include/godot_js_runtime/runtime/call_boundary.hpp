#ifndef GODOT_JS_RUNTIME_CALL_BOUNDARY_HPP
#define GODOT_JS_RUNTIME_CALL_BOUNDARY_HPP

#include <functional>

namespace godot_js_runtime {

// What Godot does while it calls into JavaScript.
enum class CallMoment {
	// Between two pieces of work: the Promise jobs may run at once.
	SETTLED,
	// Possibly in the middle of a layout, a redraw or a change of the scene
	// tree, where Godot refuses or forgets some requests. It may also make
	// many such calls in a row. The jobs run once, after all of that.
	ENGINE_WORK,
};

// Told about each call from Godot into JavaScript. When the outermost call
// ends, no JavaScript is on the stack.
class JavaScriptCallBoundary {
public:
	virtual ~JavaScriptCallBoundary() = default;
	virtual void enter_call() noexcept = 0;
	virtual void leave_call(CallMoment moment) noexcept = 0;
	// The busy listener runs, in the middle of a script (see
	// RuntimeHost::set_busy_listener). No other JavaScript may run then: a
	// call has to wait for the end of the script.
	virtual bool calls_wait() const noexcept = 0;
	virtual void postpone(std::function<void()> call) = 0;
};

// Marks one call from Godot into JavaScript (no-op without a boundary). It
// must end after the call converted its result, because Promise jobs can run
// when it ends.
class JavaScriptCallScope {
public:
	JavaScriptCallScope(JavaScriptCallBoundary *boundary, CallMoment moment) noexcept :
			boundary(boundary), moment(moment) {
		if (boundary != nullptr) {
			boundary->enter_call();
		}
	}

	~JavaScriptCallScope() {
		if (boundary != nullptr) {
			boundary->leave_call(moment);
		}
	}

	JavaScriptCallScope(const JavaScriptCallScope &) = delete;
	JavaScriptCallScope &operator=(const JavaScriptCallScope &) = delete;

private:
	JavaScriptCallBoundary *boundary;
	CallMoment moment;
};

} // namespace godot_js_runtime

#endif // GODOT_JS_RUNTIME_CALL_BOUNDARY_HPP
