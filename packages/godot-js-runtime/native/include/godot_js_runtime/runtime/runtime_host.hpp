#ifndef GODOT_JS_RUNTIME_RUNTIME_HOST_HPP
#define GODOT_JS_RUNTIME_RUNTIME_HOST_HPP

#include <chrono>
#include <cstddef>
#include <cstdint>
#include <functional>
#include <memory>
#include <optional>
#include <string>
#include <vector>

#include "godot_js_runtime/runtime/call_boundary.hpp"
#include "godot_js_runtime/runtime/resource_provider.hpp"
#include "quickjs.h"

namespace godot_js_runtime {

class RuntimeModuleProvider;

struct RuntimeOptions {
	std::size_t memory_limit_bytes = 64 * 1024 * 1024;
	std::size_t stack_limit_bytes = 1024 * 1024;
	std::uint64_t interrupt_interval_milliseconds = 1;
	std::uint64_t execution_timeout_milliseconds = 1000;
	std::size_t max_jobs_per_pump = 10000;
	// How much the heap may grow before a collection interrupts JavaScript;
	// half of the heap when that is more.
	std::size_t garbage_growth_bytes = 32 * 1024 * 1024;
	bool abort_on_leaks = false;
};

struct GarbageCollectionInfo {
	std::size_t heap_bytes = 0;
	// The heap size at which a collection interrupts JavaScript.
	std::size_t threshold_bytes = 0;
	// Collections of the new objects between two frames, and the longest.
	std::uint64_t young_collections = 0;
	std::uint64_t longest_young_microseconds = 0;
	// Collections of the whole heap in idle time, and the longest.
	std::uint64_t idle_collections = 0;
	std::uint64_t longest_idle_microseconds = 0;
	// Collections that interrupted JavaScript. Several inside one call count
	// as one.
	std::uint64_t forced_collections = 0;
};

struct JavaScriptException {
	std::string name;
	std::string message;
	std::string stack;
	std::string source;
	int line = 0;
	int column = 0;
	bool source_mapped = false;
};

struct EvaluationResult {
	bool ok = false;
	std::string value;
	std::optional<JavaScriptException> exception;
	std::size_t jobs_executed = 0;
};

// How the embedder takes part in the Promise jobs that run after a call.
struct PromiseJobHooks {
	// False while the jobs have to wait for the frame.
	std::function<bool()> may_run;
	// Asks for one call of run_waiting_jobs() when the engine has finished
	// its current work. Without it the jobs wait for the frame.
	std::function<void()> schedule;
	std::function<void(const EvaluationResult &)> on_failure;
};

using JavaScriptOperation = std::function<JSValue(JSContext *)>;

std::string format_exception(const JavaScriptException &exception);

class RuntimeHost {
public:
	RuntimeHost(
			ResourceProvider &resource_provider,
			ConsoleSink &console_sink,
			RuntimeOptions options = {},
			RuntimeModuleProvider *module_provider = nullptr);
	~RuntimeHost();

	RuntimeHost(const RuntimeHost &) = delete;
	RuntimeHost &operator=(const RuntimeHost &) = delete;
	RuntimeHost(RuntimeHost &&) noexcept;
	RuntimeHost &operator=(RuntimeHost &&) noexcept;

	EvaluationResult evaluate_script(
			const std::string &source,
			const std::string &source_path = "res://eval.js");
	EvaluationResult validate_syntax(
			const std::string &source,
			const std::string &source_path,
			bool module);
	// Compiles a CommonJS bundle for the resource `path` into the contents of
	// its bytecode file (see bytecode_package.hpp). An app that has another
	// text than `source` at `path` gives that text as `stand_in`.
	EvaluationResult compile_bytecode(
			const std::string &source,
			const std::string &path,
			std::string &package,
			const std::string &stand_in = {});
	EvaluationResult evaluate_module(const std::string &entry_path);
	EvaluationResult evaluate_commonjs(const std::string &entry_path);
	EvaluationResult evaluate_module_default(
			const std::string &entry_path,
			JSValue &default_export);
	EvaluationResult evaluate_commonjs_default(
			const std::string &entry_path,
			JSValue &default_export);
	EvaluationResult run_javascript_operation(
			const std::string &source_path,
			const JavaScriptOperation &operation,
			JSValue *result = nullptr);
	EvaluationResult pump_jobs();
	// Runs the waiting Promise jobs once per frame, and starts a new job
	// allowance (max_jobs_per_pump) for the calls until the next frame.
	EvaluationResult pump_frame_jobs();
	// When the outermost call inside this boundary ends, the Promise jobs run
	// or are scheduled (see CallMoment). All of them together stay within the
	// allowance of the frame, so an endless chain of jobs costs no more than
	// one pump per frame.
	JavaScriptCallBoundary *call_boundary() noexcept;
	void set_promise_job_hooks(PromiseJobHooks hooks);
	void run_waiting_jobs() noexcept;
	// Called about every interrupt_interval_milliseconds while JavaScript
	// runs, in the middle of it. Its time does not count toward the
	// execution limit, and calls into JavaScript wait until the script has
	// ended. An empty function takes it away.
	void set_busy_listener(std::function<void()> listener);
	std::vector<std::string> consume_changed_resource_module_paths();

	void request_interrupt();
	void collect_garbage();
	// Call at the end of each frame. A collection stops everything for a time
	// that grows with the heap, so it runs where nobody sees it: when the
	// screen has not changed for a while, or, on a screen that never stops
	// moving, when no JavaScript ran for a while and much garbage waits.
	void collect_idle_garbage(
			bool screen_changed,
			std::chrono::steady_clock::time_point now);
	GarbageCollectionInfo garbage_collection_info() const;
	std::size_t memory_usage_bytes() const;
	// Modules that started from bytecode and not from their source.
	std::size_t bytecode_module_count() const;
	void shutdown();
	bool is_running() const;
	bool is_executing() const;
	std::string initialization_error() const;
	JSContext *javascript_context() const noexcept;

	static std::size_t live_runtime_count();
	static std::string runtime_version();
	static std::string quickjs_version();
	static const std::vector<std::string> &runtime_features();

private:
	struct Impl;
	std::unique_ptr<Impl> impl;
};

} // namespace godot_js_runtime

#endif // GODOT_JS_RUNTIME_RUNTIME_HOST_HPP
