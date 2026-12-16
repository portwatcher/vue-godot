#ifndef GODOT_JS_RUNTIME_EXECUTION_BUDGET_HPP
#define GODOT_JS_RUNTIME_EXECUTION_BUDGET_HPP

#include <cstdint>
#include <vector>

namespace godot_js_runtime {

// The time JavaScript spends in native calls, which the execution limit of
// a RuntimeHost does not count. A binding reports every native call it makes
// (NativeCallScope) and every return into JavaScript from inside one, such
// as a signal callback (JavaScriptReentryScope); JavaScript that runs inside
// a native call counts again.
//
// Native calls are timed with a cheap coarse clock (about 1 ns per reading
// on macOS), so the accounting costs little on every call.
class ExecutionBudget {
public:
	// Monotonic ticks of the coarse clock.
	static std::uint64_t now_ticks() noexcept;
	static std::uint64_t ticks_to_nanoseconds(std::uint64_t ticks) noexcept;

	// Starts a new execution: nothing excluded yet. Only the outermost
	// execution may restart: inside a nested one this would drop the native
	// call it is nested in (its time would count as JavaScript).
	void restart() noexcept {
		native_depth = 0;
		saved_depths.clear();
		excluded_ticks = 0;
		longest_ticks = 0;
		longest_owner = nullptr;
		longest_name = nullptr;
		current_owner = nullptr;
		current_name = nullptr;
	}

	void enter_native(const char *owner, const char *name) noexcept {
		if (native_depth++ == 0) {
			native_entered_at = now_ticks();
			current_owner = owner;
			current_name = name;
		}
	}

	void leave_native() noexcept {
		if (native_depth > 0 && --native_depth == 0) {
			close_native_interval();
		}
	}

	// JavaScript runs again inside a native call: the native time so far is
	// excluded, and the JavaScript that follows counts.
	void enter_javascript() {
		saved_depths.push_back(native_depth);
		if (native_depth > 0) {
			close_native_interval();
			native_depth = 0;
		}
	}

	void leave_javascript() noexcept {
		if (saved_depths.empty()) {
			return;
		}
		native_depth = saved_depths.back();
		saved_depths.pop_back();
		if (native_depth > 0) {
			native_entered_at = now_ticks();
		}
	}

	std::uint64_t excluded_nanoseconds() const noexcept {
		return ticks_to_nanoseconds(excluded_ticks);
	}

	// The longest single native call since restart(); null names when there
	// was none.
	std::uint64_t longest_native_nanoseconds() const noexcept {
		return ticks_to_nanoseconds(longest_ticks);
	}

	const char *longest_native_owner() const noexcept {
		return longest_owner;
	}

	const char *longest_native_name() const noexcept {
		return longest_name;
	}

private:
	void close_native_interval() noexcept {
		const std::uint64_t now = now_ticks();
		const std::uint64_t elapsed = now > native_entered_at ? now - native_entered_at : 0;
		excluded_ticks += elapsed;
		if (elapsed >= longest_ticks) {
			longest_ticks = elapsed;
			longest_owner = current_owner;
			longest_name = current_name;
		}
	}

	int native_depth = 0;
	std::vector<int> saved_depths;
	std::uint64_t native_entered_at = 0;
	std::uint64_t excluded_ticks = 0;
	std::uint64_t longest_ticks = 0;
	const char *current_owner = nullptr;
	const char *current_name = nullptr;
	const char *longest_owner = nullptr;
	const char *longest_name = nullptr;
};

// Marks a native call made from JavaScript (no-op without a budget).
class NativeCallScope {
public:
	NativeCallScope(ExecutionBudget *budget, const char *owner, const char *name) noexcept :
			budget(budget) {
		if (budget != nullptr) {
			budget->enter_native(owner, name);
		}
	}

	~NativeCallScope() {
		if (budget != nullptr) {
			budget->leave_native();
		}
	}

	NativeCallScope(const NativeCallScope &) = delete;
	NativeCallScope &operator=(const NativeCallScope &) = delete;

private:
	ExecutionBudget *budget;
};

// Marks JavaScript that native code calls (a callback), possibly inside a
// native call (no-op without a budget).
class JavaScriptReentryScope {
public:
	explicit JavaScriptReentryScope(ExecutionBudget *budget) :
			budget(budget) {
		if (budget != nullptr) {
			budget->enter_javascript();
		}
	}

	~JavaScriptReentryScope() {
		if (budget != nullptr) {
			budget->leave_javascript();
		}
	}

	JavaScriptReentryScope(const JavaScriptReentryScope &) = delete;
	JavaScriptReentryScope &operator=(const JavaScriptReentryScope &) = delete;

private:
	ExecutionBudget *budget;
};

} // namespace godot_js_runtime

#endif // GODOT_JS_RUNTIME_EXECUTION_BUDGET_HPP
