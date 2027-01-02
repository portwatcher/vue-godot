#include <algorithm>
#include <chrono>
#include <cstdlib>
#include <functional>
#include <iostream>
#include <string>
#include <thread>
#include <unordered_map>
#include <utility>
#include <vector>

#include "godot_js_runtime/runtime/bytecode_package.hpp"
#include "godot_js_runtime/runtime/execution_budget.hpp"
#include "godot_js_runtime/runtime/module_resolver.hpp"
#include "godot_js_runtime/runtime/module_format.hpp"
#include "godot_js_runtime/runtime/resource_provider.hpp"
#include "godot_js_runtime/runtime/runtime_host.hpp"
#include "godot_js_runtime/runtime/runtime_module_provider.hpp"
#include "godot_js_runtime/runtime/source_map.hpp"

namespace {

using godot_js_runtime::ConsoleLevel;
using godot_js_runtime::ConsoleMessage;
using godot_js_runtime::ConsoleSink;
using godot_js_runtime::EvaluationResult;
using godot_js_runtime::ExecutionBudget;
using godot_js_runtime::CallMoment;
using godot_js_runtime::JavaScriptCallBoundary;
using godot_js_runtime::JavaScriptCallScope;
using godot_js_runtime::JavaScriptReentryScope;
using godot_js_runtime::NativeCallScope;
using godot_js_runtime::ModuleKind;
using godot_js_runtime::ModuleResolution;
using godot_js_runtime::ResourceProvider;
using godot_js_runtime::RuntimeHost;
using godot_js_runtime::RuntimeModuleProvider;
using godot_js_runtime::RuntimeOptions;
using godot_js_runtime::SourceMap;
using godot_js_runtime::SourceMapRegistry;

class MemoryResources final : public ResourceProvider {
public:
	std::unordered_map<std::string, std::string> files;

	bool exists(const std::string &path) const noexcept override {
		return files.find(path) != files.end();
	}

	bool read_text(
			const std::string &path,
			std::string &contents,
			std::string &error) const noexcept override {
		const auto iterator = files.find(path);
		if (iterator == files.end()) {
			error = "Missing memory resource: " + path;
			return false;
		}
		contents = iterator->second;
		return true;
	}

	bool read_bytecode(
			const std::string &path,
			std::string &contents) const noexcept override {
		std::string error;
		return read_text(path, contents, error);
	}
};

class RecordingConsole final : public ConsoleSink {
public:
	std::vector<ConsoleMessage> messages;

	void write(const ConsoleMessage &message) noexcept override {
		messages.push_back(message);
	}
};

void expect(bool condition, const std::string &message) {
	if (!condition) {
		std::cerr << "[native-test] assertion failed: " << message << '\n';
		std::exit(EXIT_FAILURE);
	}
}

void expect_ok(const EvaluationResult &result, const std::string &operation) {
	if (!result.ok) {
		const std::string detail = result.exception.has_value()
				? godot_js_runtime::format_exception(*result.exception)
				: std::string("missing exception detail");
		std::cerr << "[native-test] " << operation << " failed: " << detail << '\n';
		std::exit(EXIT_FAILURE);
	}
}

void expect_failure(const EvaluationResult &result, const std::string &operation) {
	expect(!result.ok, operation + " unexpectedly succeeded");
	expect(result.exception.has_value(), operation + " did not return exception detail");
}

RuntimeOptions leak_checked_options() {
	RuntimeOptions options;
	options.abort_on_leaks = true;
	return options;
}

void test_evaluation_exceptions_console_and_features() {
	MemoryResources resources;
	RecordingConsole console;
	RuntimeHost runtime(resources, console, leak_checked_options());

	expect(runtime.is_running(), "runtime did not start");
	expect(RuntimeHost::live_runtime_count() == 1, "live runtime counter did not increment");
	expect(!RuntimeHost::runtime_version().empty(), "runtime version is empty");
	expect(RuntimeHost::quickjs_version() == "0.18.0", "unexpected QuickJS-ng version");
	expect(runtime.memory_usage_bytes() > 0, "runtime memory usage was not reported");

	const EvaluationResult arithmetic = runtime.evaluate_script(
			"1 + 2",
			"res://tests/arithmetic.js");
	expect_ok(arithmetic, "arithmetic evaluation");
	expect(arithmetic.value == "3", "arithmetic result was not converted to text");

	const EvaluationResult console_result = runtime.evaluate_script(
			"console.debug('debug'); console.log('log'); console.info('info'); console.warn('careful', 7); console.error('error')",
			"res://tests/console.js");
	expect_ok(console_result, "console evaluation");
	expect(console.messages.size() == 5, "console levels were not routed to the host");
	const std::vector<ConsoleLevel> expected_levels = {
		ConsoleLevel::DEBUG,
		ConsoleLevel::LOG,
		ConsoleLevel::INFO,
		ConsoleLevel::WARNING,
		ConsoleLevel::ERROR,
	};
	for (std::size_t index = 0; index < expected_levels.size(); ++index) {
		expect(console.messages[index].level == expected_levels[index], "console level changed in transit");
	}
	expect(console.messages[3].text == "careful 7", "console arguments were not joined");
	expect(
			console.messages[0].source.find("res://tests/console.js") != std::string::npos,
			"console source context was not captured");

	const EvaluationResult failure = runtime.evaluate_script(
			"throw new TypeError('phase-two-boom')",
			"res://tests/exception.js");
	expect_failure(failure, "exception conversion");
	expect(failure.exception->name == "TypeError", "exception name was not preserved");
	expect(
			failure.exception->message.find("phase-two-boom") != std::string::npos,
			"exception message was not preserved");
	expect(
			failure.exception->source == "res://tests/exception.js",
			"exception source was not preserved");
	expect(failure.exception->line > 0, "exception line was not captured");
	expect(failure.exception->column > 0, "exception column was not captured");

	const EvaluationResult valid_module = runtime.validate_syntax(
			"export const result = 17\n",
			"res://tests/valid-module.mjs",
			true);
	expect_ok(valid_module, "compile-only module syntax validation");
	const EvaluationResult invalid_module = runtime.validate_syntax(
			"export const valid = 1\nexport const broken = ;\n",
			"res://tests/invalid-module.mjs",
			true);
	expect_failure(invalid_module, "invalid module syntax validation");
	expect(
			invalid_module.exception->source == "res://tests/invalid-module.mjs",
			"syntax validation did not preserve its source path");
	expect(
			invalid_module.exception->line == 2,
			"syntax validation did not preserve its source line; received " +
					std::to_string(invalid_module.exception->line));

	const EvaluationResult virtual_module = runtime.evaluate_script(
			"globalThis.evalFeatureCount = 0",
			"res://tests/features.js");
	expect_ok(virtual_module, "feature setup");
	expect(
			std::find(
					RuntimeHost::runtime_features().begin(),
					RuntimeHost::runtime_features().end(),
					"quickjs-ng") != RuntimeHost::runtime_features().end(),
			"runtime feature list is incomplete");
}

void test_promises_interrupt_memory_and_job_limits() {
	MemoryResources resources;
	RecordingConsole console;
	RuntimeHost runtime(resources, console, leak_checked_options());
	const EvaluationResult scheduled = runtime.evaluate_script(
			"globalThis.promiseValue = 0; Promise.resolve().then(() => { globalThis.promiseValue = 42 })",
			"res://tests/promise.js");
	expect_ok(scheduled, "Promise scheduling");
	const EvaluationResult jobs = runtime.pump_jobs();
	expect_ok(jobs, "Promise job pump");
	expect(jobs.jobs_executed > 0, "Promise job pump did not execute a job");
	const EvaluationResult promise_value = runtime.evaluate_script("globalThis.promiseValue");
	expect_ok(promise_value, "Promise result read");
	expect(promise_value.value == "42", "Promise job did not update the global value");

	RuntimeOptions interrupt_options = leak_checked_options();
	interrupt_options.execution_timeout_milliseconds = 10;
	RuntimeHost interrupted(resources, console, interrupt_options);
	const EvaluationResult infinite_loop = interrupted.evaluate_script(
			"while (true) {}",
			"res://tests/interrupt.js");
	expect_failure(infinite_loop, "interrupt handler");
	expect(
			infinite_loop.exception->message.find("interrupted") != std::string::npos,
			"interrupt exception did not identify the interruption");

	RuntimeOptions requested_interrupt_options = leak_checked_options();
	requested_interrupt_options.execution_timeout_milliseconds = 0;
	RuntimeHost requested_interrupt(resources, console, requested_interrupt_options);
	requested_interrupt.request_interrupt();
	const EvaluationResult requested = requested_interrupt.evaluate_script(
			"while (true) {}",
			"res://tests/requested-interrupt.js");
	expect_failure(requested, "requested interrupt");
	expect(
			requested.exception->message.find("interrupted") != std::string::npos,
			"requested interrupt was not observed by QuickJS-ng");

	RuntimeOptions memory_options = leak_checked_options();
	memory_options.memory_limit_bytes = 4 * 1024 * 1024;
	RuntimeHost memory_limited(resources, console, memory_options);
	const EvaluationResult allocation = memory_limited.evaluate_script(
			"new ArrayBuffer(32 * 1024 * 1024)",
			"res://tests/memory-limit.js");
	expect_failure(allocation, "allocator memory limit");
	const EvaluationResult caught_allocation = memory_limited.evaluate_script(
			"try { new ArrayBuffer(32 * 1024 * 1024) } catch {}",
			"res://tests/memory-limit-catch.js");
	expect_failure(caught_allocation, "uncatchable allocator memory limit");

	RuntimeOptions job_options = leak_checked_options();
	job_options.max_jobs_per_pump = 3;
	RuntimeHost job_limited(resources, console, job_options);
	expect_ok(
			job_limited.evaluate_script(
					"function repeat() { Promise.resolve().then(repeat) } repeat()",
					"res://tests/job-limit.js"),
			"recursive Promise scheduling");
	const EvaluationResult limited_jobs = job_limited.pump_jobs();
	expect_failure(limited_jobs, "Promise job limit");
	expect(limited_jobs.jobs_executed == 3, "Promise job limit executed an unexpected count");
}

void test_module_resolution() {
	const ModuleResolution relative = godot_js_runtime::normalize_resource_path(
			"res://scripts/player/main.mjs",
			"../shared/math.mjs");
	expect(relative.ok, "relative resource path did not normalize");
	expect(relative.path == "res://scripts/shared/math.mjs", "relative path normalized incorrectly");

	const ModuleResolution escaped = godot_js_runtime::normalize_resource_path(
			"res://main.mjs",
			"../../outside.mjs");
	expect(!escaped.ok, "resource path traversal was accepted");
	const ModuleResolution bare = godot_js_runtime::normalize_resource_path(
			"res://main.mjs",
			"node:fs");
	expect(!bare.ok, "unsupported bare module was accepted");
	const ModuleResolution runtime_module = godot_js_runtime::normalize_resource_path(
			"res://main.mjs",
			"godot-js");
	expect(runtime_module.ok && runtime_module.virtual_module, "godot-js was not virtualized");
	const ModuleResolution compatibility_module = godot_js_runtime::normalize_resource_path(
			"res://main.mjs",
			"godot-jsb");
	expect(
			compatibility_module.ok && compatibility_module.virtual_module,
			"godot-jsb was not virtualized");

	const ModuleResolution extension = godot_js_runtime::resolve_module(
			"res://main.mjs",
			"./helper",
			ModuleKind::ES_MODULE,
			[](const std::string &path) {
				return path == "res://helper.mjs";
			});
	expect(extension.ok && extension.path == "res://helper.mjs", "ESM extension lookup failed");
}

void test_esm_json_cycles_cache_and_bad_paths() {
	MemoryResources resources;
	RecordingConsole console;
	resources.files = {
		{ "res://main.mjs", R"JS(
import { collectGarbage, runtimeVersion, quickJSVersion, runtimeFeatures, hasFeature } from 'godot-js'
import { value } from './value'
import settings from './settings.json'
import { cycleValue } from './cycle/a.mjs'
import './once.mjs'
import './once.mjs'
globalThis.esmResult = JSON.stringify({
  value,
  name: settings.name,
  cycle: cycleValue(),
  runtime: runtimeVersion(),
  quickjs: quickJSVersion(),
  features: runtimeFeatures().length,
  supported: hasFeature('source-maps'),
  gc: collectGarbage() === undefined,
  loads: globalThis.esmLoads,
})
Promise.resolve().then(() => { globalThis.esmPromise = 'drained' })
)JS" },
		{ "res://value.mjs", "export const value = 17\n" },
		{ "res://settings.json", R"JSON({"name":"resource-json"})JSON" },
		{ "res://cycle/a.mjs", R"JS(
import { readA } from './b.mjs'
export const nameA = 'a'
export function cycleValue() { return readA() }
)JS" },
		{ "res://cycle/b.mjs", R"JS(
import { nameA } from './a.mjs'
export function readA() { return nameA + '-cycle' }
)JS" },
		{ "res://once.mjs", "globalThis.esmLoads = (globalThis.esmLoads || 0) + 1\n" },
		{ "res://bad.mjs", "import './missing.mjs'\n" },
	};

	RuntimeHost runtime(resources, console, leak_checked_options());
	expect_ok(runtime.evaluate_module("res://main.mjs"), "ES module entry");
	const EvaluationResult result = runtime.evaluate_script("globalThis.esmResult");
	expect_ok(result, "ES module result read");
	expect(result.value.find("resource-json") != std::string::npos, "JSON ESM import failed");
	expect(result.value.find("a-cycle") != std::string::npos, "ESM circular dependency failed");
	expect(result.value.find("\"loads\":1") != std::string::npos, "ESM cache executed a module twice");
	expect(
			result.value.find(
					"\"runtime\":\"" + RuntimeHost::runtime_version() + "\"") !=
					std::string::npos,
			"godot-js runtime version failed");
	expect(result.value.find("\"quickjs\":\"0.18.0\"") != std::string::npos, "godot-js QuickJS version failed");
	expect(result.value.find("\"supported\":true") != std::string::npos, "godot-js feature probe failed");
	expect(result.value.find("\"gc\":true") != std::string::npos, "godot-js garbage collection hook failed");

	const EvaluationResult jobs = runtime.pump_jobs();
	expect_ok(jobs, "ESM Promise drain");
	const EvaluationResult promise = runtime.evaluate_script("globalThis.esmPromise");
	expect_ok(promise, "ESM Promise value read");
	expect(promise.value == "drained", "ESM Promise job did not run");

	const EvaluationResult missing = runtime.evaluate_module("res://bad.mjs");
	expect_failure(missing, "missing ES module path");
	expect(
			missing.exception->message.find("Cannot resolve module") != std::string::npos,
			"missing ES module error did not identify resolution failure");
}

void test_commonjs_json_cycles_cache_and_vite_chunks() {
	expect(
			godot_js_runtime::detect_javascript_module_format(
					"res://dist/app.js",
					"\xEF\xBB\xBF\n  \"use strict\";\n/*! godotjs:format=commonjs */\nexports.default = 1") ==
					godot_js_runtime::JavaScriptModuleFormat::COMMONJS,
			"generated CommonJS .js metadata was not detected");
	expect(
			godot_js_runtime::detect_javascript_module_format(
					"res://dist/app.js",
					"/*! godot-js-runtime:format=commonjs */\n\"use strict\";\nexports.default = 1") ==
					godot_js_runtime::JavaScriptModuleFormat::COMMONJS,
			"godot-js-runtime CommonJS banner was not detected");
	expect(
			godot_js_runtime::detect_javascript_module_format(
					"res://plain.js",
					"export default 1") ==
					godot_js_runtime::JavaScriptModuleFormat::ES_MODULE,
			"plain .js did not default to ESM");
	expect(
			godot_js_runtime::detect_javascript_module_format(
					"res://forced.cjs",
					"module.exports = 1") ==
					godot_js_runtime::JavaScriptModuleFormat::COMMONJS,
			".cjs extension did not select CommonJS");
	expect(
			godot_js_runtime::detect_javascript_module_format(
					"res://forced.mjs",
					"/*! godotjs:format=commonjs */\nexport default 1") ==
					godot_js_runtime::JavaScriptModuleFormat::ES_MODULE,
			".mjs extension did not remain ESM");

	MemoryResources resources;
	RecordingConsole console;
	resources.files = {
		{ "res://entry.cjs", R"JS(
const runtime = require('godot-js')
const settings = require('./settings.json')
const cycle = require('./cycle/a')
const onceA = require('./once')
const onceB = require('./once')
globalThis.cjsResult = JSON.stringify({
  name: settings.name,
  cycle: cycle.fromB + ':' + cycle.seenByB,
  same: onceA === onceB,
  loads: globalThis.cjsLoads,
  version: runtime.quickJSVersion(),
  supported: runtime.hasFeature('commonjs'),
  gc: runtime.collectGarbage() === undefined,
})
Promise.resolve().then(() => require('./chunks/chunk.js')).then((chunk) => {
  globalThis.cjsChunk = chunk.asyncContractMarker
})
module.exports = { ok: true }
)JS" },
		{ "res://settings.json", R"JSON({"name":"commonjs-json"})JSON" },
		{ "res://cycle/a.js", R"JS(
exports.name = 'a'
const b = require('./b')
exports.fromB = b.name
exports.seenByB = b.fromA
)JS" },
		{ "res://cycle/b.js", R"JS(
exports.name = 'b'
const a = require('./a')
exports.fromA = a.name
)JS" },
		{ "res://once.js", R"JS(
globalThis.cjsLoads = (globalThis.cjsLoads || 0) + 1
module.exports = { marker: 'once' }
)JS" },
		{ "res://chunks/chunk.js", "exports.asyncContractMarker = 'vite-relative-chunk'\n" },
		{ "res://bad.cjs", "require('./missing')\n" },
		{ "res://catchable.cjs", R"JS(
try {
  require('godot-jsb').callable(() => {})
} catch (error) {
  globalThis.caughtBindingError = String(error)
}
)JS" },
	};

	RuntimeHost runtime(resources, console, leak_checked_options());
	expect_ok(runtime.evaluate_commonjs("res://entry.cjs"), "CommonJS entry");
	const EvaluationResult result = runtime.evaluate_script("globalThis.cjsResult");
	expect_ok(result, "CommonJS result read");
	expect(result.value.find("commonjs-json") != std::string::npos, "CommonJS JSON require failed");
	expect(result.value.find("b:a") != std::string::npos, "CommonJS circular dependency failed");
	expect(result.value.find("\"same\":true") != std::string::npos, "CommonJS cache identity failed");
	expect(result.value.find("\"loads\":1") != std::string::npos, "CommonJS module executed twice");
	expect(result.value.find("\"version\":\"0.18.0\"") != std::string::npos, "godot-js CommonJS API failed");
	expect(result.value.find("\"gc\":true") != std::string::npos, "godot-js CommonJS garbage collection hook failed");

	// QuickJS-ng 0.18 makes InternalError uncatchable, so binding failures that
	// applications can handle must be thrown as ordinary errors.
	expect_ok(runtime.evaluate_commonjs("res://catchable.cjs"), "catchable binding failure");
	const EvaluationResult caught = runtime.evaluate_script("globalThis.caughtBindingError");
	expect_ok(caught, "caught binding failure read");
	expect(
			caught.value.find("requires the Godot binding module") != std::string::npos,
			"binding failure was not catchable by JavaScript");

	const EvaluationResult jobs = runtime.pump_jobs();
	expect_ok(jobs, "Vite-style CommonJS chunk Promise drain");
	const EvaluationResult chunk = runtime.evaluate_script("globalThis.cjsChunk");
	expect_ok(chunk, "Vite-style chunk result read");
	expect(chunk.value == "vite-relative-chunk", "relative Vite chunk did not load");
	expect(
			runtime.consume_changed_resource_module_paths().empty(),
			"unchanged CommonJS graph reported a file change");
	resources.files["res://chunks/chunk.js"] =
			"exports.asyncContractMarker = 'vite-relative-chunk-rebuilt'\n";
	const std::vector<std::string> changed_paths =
			runtime.consume_changed_resource_module_paths();
	expect(
			changed_paths ==
					std::vector<std::string>{ "res://chunks/chunk.js" },
			"rebuilt Vite chunk was not reported as a changed module dependency");
	expect(
			runtime.consume_changed_resource_module_paths().empty(),
			"consumed Vite chunk change was reported twice");

	expect_ok(runtime.evaluate_commonjs("res://entry.cjs"), "cached CommonJS entry");
	const EvaluationResult loads = runtime.evaluate_script("globalThis.cjsLoads");
	expect_ok(loads, "CommonJS load count read");
	expect(loads.value == "1", "cached CommonJS entry was evaluated again");

	const EvaluationResult missing = runtime.evaluate_commonjs("res://bad.cjs");
	expect_failure(missing, "missing CommonJS path");
	expect(
			missing.exception->message.find("Cannot resolve module") != std::string::npos,
			"missing CommonJS error did not identify resolution failure");
	expect(missing.exception->source == "res://bad.cjs", "CommonJS error source was not captured");
	expect(missing.exception->line > 0 && missing.exception->column > 0, "CommonJS error location was incomplete");
}

void test_source_maps_and_fallback() {
	const std::string map_json =
			R"JSON({"version":3,"sources":["../src/original.ts"],"names":[],"mappings":"AASI"})JSON";
	std::string parse_error;
	const std::optional<SourceMap> source_map = SourceMap::parse(
			map_json,
			"res://dist/mapped.js",
			parse_error);
	expect(source_map.has_value(), "source map did not parse: " + parse_error);
	const auto original = source_map->original_position(1, 1);
	expect(original.has_value(), "source map did not resolve a generated position");
	expect(original->source == "res://src/original.ts", "source map path resolved incorrectly");
	expect(original->line == 10 && original->column == 5, "source map VLQ decoded incorrectly");

	SourceMapRegistry registry;
	expect(
			registry.register_map("res://dist/mapped.js", map_json, parse_error),
			"source map registry rejected a valid map");
	expect(
			registry.remap_stack("at run (res://dist/mapped.js:1:1)") ==
					"at run (res://src/original.ts:10:5)",
			"source-map stack remapping failed");

	MemoryResources resources;
	RecordingConsole console;
	resources.files["res://dist/mapped.js.map"] = map_json;
	RuntimeHost runtime(resources, console, leak_checked_options());
	const EvaluationResult mapped = runtime.evaluate_script(
			"throw new Error('mapped failure')\n//# sourceMappingURL=mapped.js.map",
			"res://dist/mapped.js");
	expect_failure(mapped, "source-mapped exception");
	expect(mapped.exception->source_mapped, "exception was not marked source-mapped");
	expect(mapped.exception->source == "res://src/original.ts", "exception source was not remapped");
	expect(mapped.exception->line == 10, "exception line was not remapped");

	resources.files["res://dist/invalid.js.map"] = "{not-json";
	const EvaluationResult fallback = runtime.evaluate_script(
			"throw new Error('fallback failure')\n//# sourceMappingURL=invalid.js.map",
			"res://dist/invalid.js");
	expect_failure(fallback, "invalid source-map fallback");
	expect(!fallback.exception->source_mapped, "invalid source map was applied");
	expect(fallback.exception->source == "res://dist/invalid.js", "generated source fallback was lost");
	expect(
			std::any_of(
					console.messages.begin(),
					console.messages.end(),
					[](const ConsoleMessage &message) {
						return message.text.find("Could not parse source map") != std::string::npos;
					}),
			"invalid source map did not produce a graceful warning");
}

void test_deterministic_teardown() {
	expect(RuntimeHost::live_runtime_count() == 0, "runtime leaked before teardown stress test");
	MemoryResources resources;
	RecordingConsole console;
	RuntimeOptions options = leak_checked_options();
	for (int iteration = 0; iteration < 128; ++iteration) {
		{
			RuntimeHost runtime(resources, console, options);
			expect_ok(
					runtime.evaluate_script(
							"({ iteration: " + std::to_string(iteration) + " }).iteration",
							"res://tests/teardown.js"),
					"teardown stress evaluation");
			runtime.collect_garbage();
			runtime.shutdown();
			runtime.shutdown();
			expect(!runtime.is_running(), "shutdown was not idempotent");
		}
		expect(RuntimeHost::live_runtime_count() == 0, "runtime instance leaked during teardown stress");
	}
}

// Native functions that stand in for Godot calls made from JavaScript:
// nativeSleep(ms) blocks in native code; nativeCallback(fn, ms) blocks, then
// calls back into JavaScript, as a signal handler would; nativePump(before,
// after) blocks, drains the Promise jobs of `host` from inside the native
// call (as loading a script does), and blocks again.
class NativeCallsProvider final : public RuntimeModuleProvider {
public:
	static NativeCallsProvider *active;
	ExecutionBudget *budget = nullptr;
	RuntimeHost *host = nullptr;
	std::vector<EvaluationResult> nested_pumps;

	bool supports_module(const std::string &) const noexcept override {
		return false;
	}

	bool install(JSContext *context, std::string &) override {
		active = this;
		JSValue global = JS_GetGlobalObject(context);
		JS_SetPropertyStr(context, global, "nativeSleep", JS_NewCFunction(context, native_sleep, "nativeSleep", 1));
		JS_SetPropertyStr(context, global, "nativeCallback", JS_NewCFunction(context, native_callback, "nativeCallback", 2));
		JS_SetPropertyStr(context, global, "nativePump", JS_NewCFunction(context, native_pump, "nativePump", 2));
		JS_FreeValue(context, global);
		return true;
	}

	JSModuleDef *load_es_module(JSContext *, const std::string &) override {
		return nullptr;
	}

	JSValue load_commonjs_module(JSContext *, const std::string &) override {
		return JS_UNDEFINED;
	}

	void shutdown(JSContext *) noexcept override {
		active = nullptr;
	}

	const std::vector<std::string> &feature_names() const noexcept override {
		static const std::vector<std::string> none;
		return none;
	}

	void attach_execution_budget(ExecutionBudget *execution_budget) noexcept override {
		budget = execution_budget;
	}

private:
	static void sleep_milliseconds(JSContext *context, JSValueConst value) {
		std::int32_t milliseconds = 0;
		JS_ToInt32(context, &milliseconds, value);
		std::this_thread::sleep_for(std::chrono::milliseconds(milliseconds));
	}

	static JSValue native_sleep(JSContext *context, JSValueConst, int argc, JSValueConst *argv) {
		NativeCallScope native_call(active->budget, "Test", "nativeSleep");
		sleep_milliseconds(context, argc > 0 ? argv[0] : JS_UNDEFINED);
		return JS_UNDEFINED;
	}

	static JSValue native_callback(JSContext *context, JSValueConst, int argc, JSValueConst *argv) {
		NativeCallScope native_call(active->budget, "Test", "nativeCallback");
		sleep_milliseconds(context, argc > 1 ? argv[1] : JS_UNDEFINED);
		JavaScriptReentryScope reentry(active->budget);
		return JS_Call(context, argv[0], JS_UNDEFINED, 0, nullptr);
	}

	static JSValue native_pump(JSContext *context, JSValueConst, int argc, JSValueConst *argv) {
		NativeCallScope native_call(active->budget, "Test", "nativePump");
		sleep_milliseconds(context, argc > 0 ? argv[0] : JS_UNDEFINED);
		active->nested_pumps.push_back(active->host->pump_jobs());
		sleep_milliseconds(context, argc > 1 ? argv[1] : JS_UNDEFINED);
		return JS_UNDEFINED;
	}
};

NativeCallsProvider *NativeCallsProvider::active = nullptr;

void test_execution_limit_counts_javascript_only() {
	MemoryResources resources;
	RecordingConsole console;
	RuntimeOptions options = leak_checked_options();
	options.execution_timeout_milliseconds = 200;
	// Without a limit for the whole pump, the async loop below would run
	// this many 90 ms jobs and then fail on the job limit, not hang.
	options.max_jobs_per_pump = 32;
	NativeCallsProvider provider;
	RuntimeHost runtime(resources, console, options, &provider);
	expect(provider.budget != nullptr, "the host did not attach its execution budget");

	expect_ok(
			runtime.evaluate_script(
					"nativeSleep(400); let sum = 0; for (let i = 0; i < 100000; i++) sum += i; sum",
					"res://tests/native-time.js"),
			"time in a native call counted toward the execution limit");

	const EvaluationResult after_native = runtime.evaluate_script(
			"nativeSleep(50); while (true) {}",
			"res://tests/native-then-loop.js");
	expect_failure(after_native, "JavaScript loop after a native call");
	const std::string &message = after_native.exception->message;
	expect(message.rfind("interrupted", 0) == 0, "the limit error no longer starts with 'interrupted': " + message);
	expect(message.find("JavaScript ran for") != std::string::npos, "the limit error does not report the JavaScript time: " + message);
	expect(message.find("Test.nativeSleep") != std::string::npos, "the limit error does not name the longest native call: " + message);
	expect(message.find("were not counted") != std::string::npos, "the limit error does not say native time is excluded: " + message);
	expect(message.find("does not continue") != std::string::npos, "the limit error does not say the call stops: " + message);

	expect_ok(
			runtime.evaluate_script(
					"nativeCallback(() => { let sum = 0; for (let i = 0; i < 100000; i++) sum += i; return sum }, 400)",
					"res://tests/native-callback.js"),
			"a long native call before a callback counted toward the execution limit");
	expect_failure(
			runtime.evaluate_script(
					"nativeCallback(() => { while (true) {} }, 10)",
					"res://tests/native-callback-loop.js"),
			"JavaScript in a callback inside a native call");

	// The Promise jobs of one pump share one limit.
	expect_ok(
			runtime.evaluate_script(
					"globalThis.spin = (ms) => { const end = Date.now() + ms; while (Date.now() < end) {} };"
					"globalThis.finished = 0;"
					"for (let job = 0; job < 3; job++) Promise.resolve().then(() => { spin(40); globalThis.finished++ })",
					"res://tests/promise-jobs.js"),
			"Promise job scheduling");
	expect_ok(runtime.pump_jobs(), "three Promise jobs under the limit together");
	const EvaluationResult finished = runtime.evaluate_script("globalThis.finished");
	expect_ok(finished, "Promise job count read");
	expect(finished.value == "3", "Promise jobs under the limit did not all run: " + finished.value);

	expect_ok(
			runtime.evaluate_script(
					"Promise.resolve().then(() => { while (true) {} })",
					"res://tests/promise-loop.js"),
			"Promise loop scheduling");
	const EvaluationResult looping_job = runtime.pump_jobs();
	expect_failure(looping_job, "a looping Promise job");
	expect(
			looping_job.exception->message.find("An interrupted Promise job does not continue") != std::string::npos,
			"the Promise job limit error does not name the job: " + looping_job.exception->message);

	// An async loop whose every turn stays under the limit: one pump runs
	// all its turns (each await is a new job), so only a limit for the whole
	// pump stops it.
	expect_ok(
			runtime.evaluate_script(
					"globalThis.turns = 0;"
					"(async function spinForever() { for (;;) { spin(90); globalThis.turns++; await null } })()",
					"res://tests/async-spin.js"),
			"async loop start");
	const auto pump_started = std::chrono::steady_clock::now();
	const EvaluationResult spinning = runtime.pump_jobs();
	const auto pump_milliseconds = std::chrono::duration_cast<std::chrono::milliseconds>(
			std::chrono::steady_clock::now() - pump_started)
										   .count();
	expect_failure(spinning, "an async loop of short Promise jobs");
	const std::string &spin_message = spinning.exception->message;
	expect(spin_message.rfind("interrupted", 0) == 0, "the async loop was not stopped by the limit: " + spin_message);
	expect(spin_message.find("Promise jobs of one pump (this job:") != std::string::npos,
			"the pump limit error does not count the jobs: " + spin_message);
	expect(pump_milliseconds < 1000,
			"one pump of short Promise jobs ran for " + std::to_string(pump_milliseconds) + " ms");
	const EvaluationResult turns = runtime.evaluate_script("globalThis.turns");
	expect_ok(turns, "async loop turn count read");
	expect(std::stoi(turns.value) <= 4, "the async loop ran " + turns.value + " turns in one pump");
	expect_ok(runtime.pump_jobs(), "an interrupted async loop leaves no jobs behind");
}

// A pump nested in a native call (a script loaded while JavaScript runs)
// counts toward the call around it, and must not reset its clock.
void test_nested_pump_keeps_the_outer_execution() {
	MemoryResources resources;
	RecordingConsole console;
	RuntimeOptions options = leak_checked_options();
	options.execution_timeout_milliseconds = 200;
	NativeCallsProvider provider;
	RuntimeHost runtime(resources, console, options, &provider);
	provider.host = &runtime;

	// The native time on both sides of the nested pump is excluded.
	expect_ok(
			runtime.evaluate_script(
					"Promise.resolve().then(() => {});"
					"nativePump(150, 300);"
					"let sum = 0; for (let i = 0; i < 100000; i++) sum += i; sum",
					"res://tests/nested-pump-native.js"),
			"native time after a nested pump counted as JavaScript");
	expect(provider.nested_pumps.size() == 1 && provider.nested_pumps[0].ok &&
					provider.nested_pumps[0].jobs_executed == 1,
			"the nested pump did not run its job");

	// The JavaScript on both sides of the nested pump shares one limit, and
	// the error names the call, not a Promise job.
	const EvaluationResult renewed = runtime.evaluate_script(
			"const spin = (ms) => { const end = Date.now() + ms; while (Date.now() < end) {} };"
			"Promise.resolve().then(() => {});"
			"spin(150); nativePump(0, 0); spin(150); 'not interrupted'",
			"res://tests/nested-pump-limit.js");
	expect_failure(renewed, "JavaScript over the limit around a nested pump");
	expect(renewed.exception->message.find("An interrupted call does not continue") != std::string::npos,
			"a nested pump changed the label of the call: " + renewed.exception->message);
}

std::string evaluated(RuntimeHost &runtime, const std::string &source) {
	const EvaluationResult result = runtime.evaluate_script(source);
	expect_ok(result, source);
	return result.value;
}

void test_promise_jobs_run_when_the_outermost_call_ends() {
	MemoryResources resources;
	RecordingConsole console;
	RuntimeOptions options = leak_checked_options();
	options.max_jobs_per_pump = 50;
	RuntimeHost runtime(resources, console, options);
	JavaScriptCallBoundary *boundary = runtime.call_boundary();
	bool may_run = true;
	int scheduled = 0;
	std::vector<EvaluationResult> failures;
	runtime.set_promise_job_hooks({
			[&may_run] { return may_run; },
			[&scheduled] { ++scheduled; },
			[&failures](const EvaluationResult &result) { failures.push_back(result); },
	});

	// Two timers of one frame: the jobs of the first run before the second.
	evaluated(runtime,
			"globalThis.log = [];"
			"globalThis.timer = (name) => { log.push(name);"
			"  Promise.resolve().then(() => log.push(name + '1')).then(() => log.push(name + '2')) }");
	for (const char *name : { "a", "b" }) {
		const JavaScriptCallScope call(boundary, CallMoment::SETTLED);
		evaluated(runtime, std::string("timer('") + name + "')");
	}
	expect(evaluated(runtime, "log.join()") == "a,a1,a2,b,b1,b2", "Promise jobs did not run between two calls");

	{
		const JavaScriptCallScope outer(boundary, CallMoment::SETTLED);
		expect(runtime.is_executing(), "a call from Godot is not reported as execution");
		{
			const JavaScriptCallScope inner(boundary, CallMoment::SETTLED);
			evaluated(runtime, "log = []; timer('n')");
		}
		expect(evaluated(runtime, "log.join()") == "n", "Promise jobs ran inside the outer call");
	}
	expect(evaluated(runtime, "log.join()") == "n,n1,n2", "Promise jobs did not run after the outer call");
	expect(!runtime.is_executing(), "the call boundary stayed open");

	// Many calls during one piece of the engine's work: one drain after it.
	evaluated(runtime, "log = []");
	for (const char *name : { "a", "b" }) {
		const JavaScriptCallScope call(boundary, CallMoment::ENGINE_WORK);
		evaluated(runtime, std::string("timer('") + name + "')");
	}
	expect(evaluated(runtime, "log.join()") == "a,b" && scheduled == 2,
			"Promise jobs ran during the work of the engine");
	{
		const JavaScriptCallScope call(boundary, CallMoment::ENGINE_WORK);
		runtime.run_waiting_jobs();
		expect(evaluated(runtime, "log.join()") == "a,b", "scheduled jobs ran inside a call");
	}
	runtime.run_waiting_jobs();
	expect(evaluated(runtime, "log.join()") == "a,b,a1,b1,a2,b2", "the scheduled jobs did not run");

	may_run = false;
	{
		const JavaScriptCallScope call(boundary, CallMoment::SETTLED);
		evaluated(runtime, "log = []; timer('w')");
	}
	expect(evaluated(runtime, "log.join()") == "w", "Promise jobs ran while the embedder refused them");
	may_run = true;
	expect_ok(runtime.pump_frame_jobs(), "the jobs that waited for the frame");
	expect(evaluated(runtime, "log.join()") == "w,w1,w2", "the frame did not run the jobs that waited");

	// An endless chain gets one allowance per frame, not one per call.
	evaluated(runtime,
			"globalThis.turns = 0; globalThis.stop = false;"
			"(async () => { while (!stop) { turns++; await null } })()");
	for (int call_index = 0; call_index < 5; ++call_index) {
		const JavaScriptCallScope call(boundary, CallMoment::SETTLED);
		evaluated(runtime, "0");
	}
	const int after_calls = std::stoi(evaluated(runtime, "turns"));
	expect(after_calls > 10 && after_calls <= 51, "an endless job chain ran " + std::to_string(after_calls) + " turns");
	expect(failures.empty(), "a call reported the job allowance as an error");
	expect_failure(runtime.pump_frame_jobs(), "the frame pump of an endless job chain");
	{
		const JavaScriptCallScope call(boundary, CallMoment::SETTLED);
		evaluated(runtime, "0");
	}
	const int after_frame = std::stoi(evaluated(runtime, "turns"));
	expect(after_frame <= after_calls + 50, "a call ran jobs after the frame used the allowance");
	evaluated(runtime, "stop = true");
	expect_ok(runtime.pump_frame_jobs(), "the end of the job chain");
}

void test_busy_listener_runs_in_the_middle_of_a_script() {
	MemoryResources resources;
	RecordingConsole console;
	RuntimeOptions options = leak_checked_options();
	options.execution_timeout_milliseconds = 300;
	RuntimeHost runtime(resources, console, options);
	JavaScriptCallBoundary *boundary = runtime.call_boundary();
	int scheduled = 0;
	runtime.set_promise_job_hooks({ {}, [&scheduled] { ++scheduled; }, {} });
	evaluated(runtime, "globalThis.log = []; globalThis.work = (ms) => { const end = Date.now() + ms; while (Date.now() < end); }");

	// The time of the listener does not count: 400 ms of it in a script that may run for 300 ms.
	int told = 0;
	int nested = 0;
	runtime.set_busy_listener([&] {
		++told;
		expect(boundary->calls_wait(), "a call does not wait while the busy listener runs");
		if (told == 1) {
			boundary->postpone([&runtime, boundary] {
				const JavaScriptCallScope call(boundary, CallMoment::ENGINE_WORK);
				evaluated(runtime, "log.push('call')");
			});
			nested = scheduled;
		}
		if (told <= 4) {
			std::this_thread::sleep_for(std::chrono::milliseconds(100));
		}
	});
	{
		const JavaScriptCallScope call(boundary, CallMoment::ENGINE_WORK);
		evaluated(runtime, "let n = 0; for (let i = 0; i < 1000000; i++) n += i; log.push('script')");
	}
	expect(told >= 4, "the busy listener ran only " + std::to_string(told) + " times");
	expect(nested == 1, "nothing was scheduled for the call that waits");
	expect(!boundary->calls_wait(), "calls wait after the busy listener");
	expect(evaluated(runtime, "log.join()") == "script", "a call ran in the middle of a script");
	{
		const JavaScriptCallScope call(boundary, CallMoment::ENGINE_WORK);
		runtime.run_waiting_jobs();
		expect(evaluated(runtime, "log.join()") == "script", "a call that waits ran inside another one");
	}
	runtime.run_waiting_jobs();
	expect(evaluated(runtime, "log.join()") == "script,call", "the call that waited did not run");

	runtime.set_busy_listener([&told] { told = -1000000; });
	runtime.set_busy_listener({});
	told = 0;
	evaluated(runtime, "work(10)");
	expect(told == 0, "a busy listener that was taken away still runs");
}

void test_promise_job_limit_after_a_call() {
	MemoryResources resources;
	RecordingConsole console;
	RuntimeOptions options = leak_checked_options();
	options.execution_timeout_milliseconds = 100;
	RuntimeHost runtime(resources, console, options);
	std::vector<EvaluationResult> failures;
	runtime.set_promise_job_hooks({
			{},
			{},
			[&failures](const EvaluationResult &result) { failures.push_back(result); },
	});
	{
		const JavaScriptCallScope call(runtime.call_boundary(), CallMoment::SETTLED);
		evaluated(runtime, "Promise.resolve().then(() => { while (true) {} })");
	}
	expect(failures.size() == 1 && failures[0].exception.has_value() &&
					failures[0].exception->message.find("An interrupted Promise job") != std::string::npos,
			"a looping job after a call was not stopped and reported");
}

void test_unhandled_rejections_are_reported_after_the_jobs() {
	MemoryResources resources;
	RecordingConsole console;
	RuntimeOptions options = leak_checked_options();
	options.max_jobs_per_pump = 50;
	int scheduled = 0;
	const auto reported = [&console] {
		std::string text;
		for (const ConsoleMessage &message : console.messages) {
			expect(message.level == ConsoleLevel::ERROR, "a rejection is not an error message");
			text += (text.empty() ? "" : "|") + message.text;
		}
		console.messages.clear();
		return text;
	};
	const std::string prefix = "Unhandled Promise rejection: ";
	{
		RuntimeHost runtime(resources, console, options);
		runtime.set_promise_job_hooks({ {}, [&scheduled] { ++scheduled; }, {} });
		const auto call = [&runtime](const std::string &source, CallMoment moment = CallMoment::SETTLED) {
			const JavaScriptCallScope scope(runtime.call_boundary(), moment);
			evaluated(runtime, source);
		};

		for (const char *handled : {
					 "Promise.resolve().then(() => Promise.reject(new Error('x'))).catch(() => {})",
					 "Promise.reject(new Error('x')).catch(() => {})",
					 "{ const p = Promise.reject(new Error('x')); Promise.resolve().then(() => {}).then(() => p.catch(() => {})) }",
					 "{ const f = async () => { await null; throw new Error('x') };"
					 "  (async () => { try { await f() } catch {} })() }",
					 "Promise.allSettled([Promise.reject(1), Promise.reject(2)])",
			 }) {
			call(handled);
			expect(reported().empty(), std::string("reported a handled rejection: ") + handled);
		}

		call("Promise.reject(new Error('no job'))");
		expect(reported() == prefix + "Error: no job", "a rejection without a job was not reported");
		call("Promise.resolve().then(() => { throw new Error('in a job') })");
		expect(reported() == prefix + "Error: in a job", "a rejection in a job was not reported");
		call("(async () => { await null; throw new Error('async') })()");
		expect(reported() == prefix + "Error: async", "a rejected async function was not reported");
		call("{ const p = Promise.reject(new Error('both')); p.then(() => {}); p.then(() => {}) }");
		expect(reported() == prefix + "Error: both|" + prefix + "Error: both",
				"the Promises that then() returned were not reported");
		call("for (const name of ['a', 'b', 'c']) { const p = Promise.reject(name); if (name === 'b') p.catch(() => {}) }");
		expect(reported() == prefix + "a|" + prefix + "c", "handling one rejection changed the others");
		call("Promise.reject({ toString() { throw 1 } })");
		expect(reported() == prefix + "<unprintable>", "a reason without a text was not reported");
		call("0");
		expect_ok(runtime.pump_frame_jobs(), "the frame after the rejections");
		expect(reported().empty(), "a rejection was reported twice");

		// Too late for this one, as in a browser: the queue was empty.
		call("globalThis.late = Promise.reject('late')");
		expect(reported() == prefix + "late", "a rejection was not reported before a later call");
		call("late.catch(() => {})");
		expect(reported().empty(), "a late handler caused a message");

		// A script that loads during a call pumps the jobs. The call can
		// still handle its Promise.
		{
			const JavaScriptCallScope scope(runtime.call_boundary(), CallMoment::SETTLED);
			evaluated(runtime, "globalThis.outer = Promise.reject('outer')");
			expect_ok(runtime.pump_jobs(), "a pump inside a call");
			expect(reported().empty(), "reported before the call ended");
			evaluated(runtime, "outer.catch(() => {})");
		}
		expect(reported().empty(), "reported a rejection that the call handled");

		// During the work of the engine: with the jobs, after that work.
		scheduled = 0;
		call("Promise.reject('engine')", CallMoment::ENGINE_WORK);
		expect(reported().empty() && scheduled == 1, "the report of a rejection was not scheduled");
		runtime.run_waiting_jobs();
		expect(reported() == prefix + "engine", "the scheduled report is missing");

		// JavaScript outside a call, for example a constructor.
		evaluated(runtime, "Promise.reject('constructor')");
		expect(reported().empty(), "reported without a pump");
		expect_ok(runtime.pump_frame_jobs(), "the frame after a constructor");
		expect(reported() == prefix + "constructor", "the frame did not report a rejection");

		// A job chain without an end does not hide a rejection.
		evaluated(runtime,
				"globalThis.stop = false; (async () => { while (!stop) await null })();"
				"Promise.reject('endless')");
		expect_failure(runtime.pump_frame_jobs(), "the frame pump of an endless job chain");
		expect(reported() == prefix + "endless", "an endless job chain hid a rejection");
		evaluated(runtime, "stop = true");
		expect_ok(runtime.pump_frame_jobs(), "the end of the job chain");

		evaluated(runtime, "Promise.reject({ toString() { Promise.reject('again'); return 'last' } })");
	}
	expect(reported() == prefix + "last", "a rejection before the shutdown was not reported");
}

void test_collection_of_new_objects_keeps_what_lives() {
	MemoryResources resources;
	RecordingConsole console;
	RuntimeOptions options = leak_checked_options();
	options.execution_timeout_milliseconds = 0;
	RuntimeHost runtime(resources, console, options);
	JavaScriptCallBoundary *boundary = runtime.call_boundary();
	const auto run = [&](const std::string &source) {
		const JavaScriptCallScope call(boundary, CallMoment::SETTLED);
		const EvaluationResult result = runtime.evaluate_script(source, "res://tests/young.js");
		expect_ok(result, "young");
		return result.value;
	};
	auto now = std::chrono::steady_clock::time_point{} + std::chrono::hours(1);
	const auto rest = [&]() {
		for (int index = 0; index < 20; ++index) {
			now += std::chrono::milliseconds(16);
			runtime.collect_idle_garbage(false, now);
		}
	};
	run(R"JS(
		let seed = 7
		const random = (n) => (seed = (seed * 48271) % 2147483647) % n
		class Node {
			constructor(id) { this.id = id; this.self = this; this.links = []; this.read = () => this.id }
			get twin() { return this.links[0] ?? this }
		}
		const live = [], weak = new WeakMap(), gone = [], map = new Map(), waits = []
		let made = 0
		function* walk(node) { for (;;) yield node.read() }
		const later = async (node) => { await new Promise((go) => waits.push(go)); return node.read() }
		const results = []
		globalThis.step = () => {
			const fresh = Array.from({ length: 3000 }, () => new Node(made++))
			for (const node of fresh) {
				node.links.push(fresh[random(fresh.length)])
				if (live.length) node.links.push(live[random(live.length)].node)
			}
			for (let k = 0; k < 60; k++) {
				const node = fresh[k * 50 + random(50)]
				const generator = walk(node)
				generator.next()
				live.push({ node, id: node.id, generator, bound: node.read.bind(null) })
				weak.set(node, { owner: node, value: node.id })
				map.set(node, [node])
				later(node).then((id) => results.push(id === node.id))
				if (live.length > 300) map.delete(live.splice(random(live.length), 1)[0].node)
			}
			for (let k = 0; k < 20; k++) live[random(live.length)].node.links.push(fresh[random(fresh.length)])
			gone.push(new WeakRef(new Node(-1)))
			for (const go of waits.splice(0, 30)) go()
		}
		globalThis.check = () => {
			const seen = new Set()
			const visit = (node) => {
				const todo = [node]
				while (todo.length) {
					const next = todo.pop()
					if (seen.has(next)) continue
					seen.add(next)
					if (next.self !== next || next.read() !== next.id || !(next.twin instanceof Node)) return false
					todo.push(...next.links)
				}
				return true
			}
			return String(live.every(({ node, id, generator, bound }) => node.id === id && generator.next().value === id && bound() === id &&
				weak.get(node).value === id && weak.get(node).owner === node && map.get(node)[0] === node && visit(node)) &&
				results.every(Boolean) && gone.every((ref) => ref.deref() === undefined))
		}
	)JS");
	for (int index = 0; index < 40; ++index) {
		run("step()");
		rest();
		expect(runtime.garbage_collection_info().young_collections >= static_cast<std::uint64_t>(index + 1), "no collection of new objects");
		expect(run("check()") == "true", "a collection of new objects broke a live one");
		if (index % 13 == 12) {
			runtime.collect_garbage();
			expect(run("check()") == "true", "a collection of everything broke a live object");
		}
	}
	expect(runtime.garbage_collection_info().forced_collections == 0, "a collection interrupted JavaScript");
}

void test_garbage_collection_waits_for_idle_time() {
	constexpr std::size_t MB = 1024 * 1024;
	MemoryResources resources;
	RecordingConsole console;
	RuntimeOptions options = leak_checked_options();
	options.memory_limit_bytes = 64 * MB;
	options.garbage_growth_bytes = 8 * MB;
	options.execution_timeout_milliseconds = 0;
	RuntimeHost runtime(resources, console, options);
	JavaScriptCallBoundary *boundary = runtime.call_boundary();
	// Cycles: reference counts alone never free them.
	const auto make_garbage = [&](int count) {
		const JavaScriptCallScope call(boundary, CallMoment::SETTLED);
		expect_ok(
				runtime.evaluate_script(
						"for (let i = 0; i < " + std::to_string(count) +
								"; i++) { const a = {}; a.a = a }",
						"res://tests/garbage.js"),
				"garbage");
	};
	auto now = std::chrono::steady_clock::time_point{} + std::chrono::hours(1);
	const auto frames = [&](int count, bool screen_changes, bool javascript_runs) {
		for (int index = 0; index < count; ++index) {
			now += std::chrono::milliseconds(16);
			if (javascript_runs) {
				make_garbage(1);
			}
			runtime.collect_idle_garbage(screen_changes, now);
		}
	};
	const auto info = [&]() { return runtime.garbage_collection_info(); };
	// An object does not have the same size on all platforms.
	const auto fill = [&](double megabytes, const std::function<void()> &make) {
		const std::size_t full = info().heap_bytes + static_cast<std::size_t>(megabytes * MB);
		while (info().heap_bytes < full) {
			make();
		}
	};
	const auto make_megabytes = [&](double megabytes) {
		fill(megabytes, [&]() { make_garbage(500); });
	};
	frames(1, true, true);
	const std::size_t start = info().heap_bytes;

	make_megabytes(2.3);
	frames(60, true, true);
	expect(info().young_collections == 0, "collected little garbage while the screen moves");
	frames(10, false, true);
	expect(info().young_collections == 0, "collected too early");
	frames(20, false, true);
	expect(info().young_collections == 1, "no collection on a still screen");
	expect(info().heap_bytes < start + MB, "the garbage is still there");
	frames(60, false, true);
	expect(info().young_collections == 1, "collected without garbage");

	// Much new memory does not wait for a still screen.
	make_megabytes(2.3);
	frames(5, true, true);
	expect(info().young_collections == 1, "collected in a frame with JavaScript");
	frames(2, true, false);
	expect(info().young_collections == 2, "no collection in a frame without JavaScript");
	make_megabytes(5);
	frames(1, true, true);
	expect(info().young_collections == 3, "no collection of much new memory");
	expect(info().heap_bytes < start + MB, "the garbage is still there");
	expect(info().idle_collections == 0, "collected the whole heap for new garbage");

	// What became garbage only after a collection waits for a long pause.
	const auto keep = [&](const std::string &source) {
		const JavaScriptCallScope call(boundary, CallMoment::SETTLED);
		expect_ok(runtime.evaluate_script(source, "res://tests/kept.js"), "kept");
	};
	keep("globalThis.kept = []");
	fill(3.2, [&]() { keep("for (let i = 0; i < 500; i++) { const a = {}; a.a = a; kept.push(a) }"); });
	frames(20, false, true);
	keep("kept = null");
	const std::size_t old = info().heap_bytes;
	expect(old > start + 2 * MB, "the old garbage is too small");
	frames(130, true, true);
	expect(info().idle_collections == 0, "collected the whole heap while the screen moves");
	frames(110, false, true);
	expect(info().idle_collections == 0, "collected the whole heap too early");
	frames(20, false, true);
	expect(info().idle_collections == 1, "no collection of the whole heap in a long pause");
	expect(info().heap_bytes < start + MB, "the old garbage is still there");
	expect(info().forced_collections == 0, "a collection interrupted JavaScript");

	// JavaScript sees a collection that interrupted it in the same frame.
	make_garbage(150000);
	expect(runtime.garbage_collection_info().forced_collections >= 1, "a forced collection is not counted yet");
	const std::size_t counted = runtime.garbage_collection_info().forced_collections;
	frames(1, true, true);
	expect(runtime.garbage_collection_info().forced_collections == counted, "a forced collection is counted twice");

	// Without idle time the heap stays below its limit.
	for (int index = 0; index < 20; ++index) {
		make_garbage(30000);
		frames(1, true, true);
		expect(info().heap_bytes <= info().threshold_bytes, "the heap is over its threshold");
		expect(info().threshold_bytes <= start + 20 * MB, "the threshold grows");
	}
	expect(runtime.garbage_collection_info().forced_collections > 0, "no collection at the threshold");

	// A growth over the memory limit still collects before the limit.
	RuntimeOptions tight = leak_checked_options();
	tight.memory_limit_bytes = 8 * MB;
	tight.garbage_growth_bytes = 1024 * MB;
	tight.execution_timeout_milliseconds = 0;
	RuntimeHost limited(resources, console, tight);
	expect_ok(
			limited.evaluate_script(
					"for (let i = 0; i < 500000; i++) { const a = {}; a.a = a }",
					"res://tests/garbage-limit.js"),
			"garbage below the memory limit");
}

void test_commonjs_bytecode_and_fallback() {
	const std::string path = "res://dist/app.js";
	const std::string bytecode_path = path + std::string(godot_js_runtime::BYTECODE_SUFFIX);
	const std::string source =
			"/*! godot-js-runtime:format=commonjs */ const { half } = require('./chunk.js');\n"
			"exports.answer = half(84) + ' ' + __filename;\n"
			"exports.fail = () => {\n  throw new Error('from bytecode')\n};";
	std::string package;
	{
		MemoryResources none;
		RecordingConsole console;
		RuntimeHost compiler(none, console, leak_checked_options());
		expect_ok(compiler.compile_bytecode(source, path, package), "bytecode of a bundle whose chunks are elsewhere");
		std::string unused;
		expect_failure(compiler.compile_bytecode("/*! godot-js-runtime:format=commonjs */ exports.a = (", path, unused), "bytecode of a syntax error");
		expect_failure(compiler.compile_bytecode("export const a = (", path, unused), "bytecode of a syntax error in a module");
		expect_failure(compiler.compile_bytecode(source, "/tmp/app.js", unused), "bytecode for a path outside the package");
	}

	const auto run = [&](const std::string &app, const std::string &bytecode, std::size_t from_bytecode, const std::string &warning) {
		MemoryResources resources;
		resources.files = {
			{ path, app },
			{ bytecode_path, bytecode },
			{ "res://dist/chunk.js", "exports.half = (value) => value / 2;" },
		};
		RecordingConsole console;
		RuntimeHost runtime(resources, console, leak_checked_options());
		expect_ok(runtime.evaluate_commonjs(path), "bundle: " + warning);
		expect(runtime.bytecode_module_count() == from_bytecode, "wrong number of bytecode modules: " + warning);
		expect(console.messages.size() == (warning.empty() ? 0U : 1U), "unexpected console messages: " + warning);
		if (!warning.empty()) {
			expect(console.messages[0].level == ConsoleLevel::WARNING &&
							console.messages[0].text.find(warning) != std::string::npos,
					"wrong warning: " + console.messages[0].text);
		}
	};
	run(source, package, 1, "");
	run(source + " ", package, 0, "the source has changed");
	run(source, "", 0, "not a bytecode file");
	std::string other_engine = package;
	other_engine.replace(other_engine.find("quickjs-ng "), 12, "quickjs-ng 9");
	run(source, other_engine, 0, "another JavaScript engine version");
	// The engine must not see damaged bytecode: its checksum skips the last
	// four bytes of some lengths, and 0xFFFFFFFF switches it off.
	const std::size_t payload_start = package.find("\n\n") + 2;
	for (const std::size_t length : { package.size() - 1, package.size() - 20, payload_start, payload_start - 1, payload_start - 9 }) {
		run(source, package.substr(0, length), 0, "incomplete or damaged");
	}
	run(source, package + '\0', 0, "incomplete or damaged");
	for (std::size_t offset = payload_start; offset < package.size(); offset += 7) {
		std::string damaged = package;
		damaged[offset] = static_cast<char>(damaged[offset] ^ 0x41);
		run(source, damaged, 0, "incomplete or damaged");
	}
	std::string unchecked = package;
	unchecked.replace(payload_start + 1, 4, 4, '\xff');
	unchecked.back() = static_cast<char>(unchecked.back() ^ 1);
	run(source, unchecked, 0, "incomplete or damaged");

	// An app can hold a short text in place of the source.
	const std::string stand_in = "/*! godot-js-runtime:format=commonjs */\nthrow new Error('no source')";
	std::string without_source;
	{
		MemoryResources none;
		RecordingConsole console;
		RuntimeHost compiler(none, console, leak_checked_options());
		expect_ok(compiler.compile_bytecode(source, path, without_source, stand_in), "bytecode for a stand-in");
	}
	run(stand_in, without_source, 1, "");
	run(source, without_source, 0, "the source has changed");

	// Same results and same error locations as from the source.
	for (const bool with_bytecode : { true, false }) {
		MemoryResources resources;
		resources.files = {
			{ path, source },
			{ "res://dist/chunk.js", "exports.half = (value) => value / 2;" },
			{ "res://entry.cjs",
					"const app = require('./dist/app.js');\n"
					"let stack = ''; try { app.fail() } catch (error) { stack = error.stack }\n"
					"module.exports = function () {}; globalThis.report = app.answer + ' ' + /app\\.js:4:\\d+/.test(stack);" },
		};
		if (with_bytecode) {
			resources.files.emplace(bytecode_path, package);
		}
		RecordingConsole console;
		RuntimeHost runtime(resources, console, leak_checked_options());
		expect_ok(runtime.evaluate_commonjs("res://entry.cjs"), "entry of the bundle");
		expect(evaluated(runtime, "report") == "42 res://dist/app.js true",
				"the bundle gave another result: " + evaluated(runtime, "report"));
	}
}

std::string bytecode_of(const std::string &source, const std::string &path, const std::string &stand_in = {}) {
	MemoryResources none;
	RecordingConsole console;
	RuntimeHost compiler(none, console, leak_checked_options());
	std::string package;
	expect_ok(compiler.compile_bytecode(source, path, package, stand_in), "bytecode of " + path);
	return package;
}

void test_es_module_bytecode() {
	const std::string stand_in = "throw new Error('no source')";
	const std::unordered_map<std::string, std::string> sources = {
		{ "res://dist/app.js",
				"import { count, grow } from './parts/counter.js';\n"
				"import * as runtime from 'godot-js';\n"
				"export default class App {}\n"
				"grow();\n"
				"globalThis.report = [count, typeof runtime.runtimeVersion, import.meta.main].join(' ');\n"
				"globalThis.open = () => import('./parts/page.js').then((page) => {\n"
				"  globalThis.page = [page.default, count, page[Symbol.toStringTag]].join(' ');\n"
				"});" },
		// This module and the next one import each other.
		{ "res://dist/parts/counter.js",
				"import { step } from './step.js';\n"
				"export let count = 1;\n"
				"export function grow() { count += step(); }" },
		{ "res://dist/parts/step.js",
				"import { count } from './counter.js';\n"
				"export const step = () => count * 2;" },
		{ "res://dist/parts/page.js",
				"import { grow } from './counter.js';\n"
				"grow();\n"
				"export default 'page';\n"
				"export const fail = () => {\n  throw new Error('from bytecode')\n};\n"
				"try { fail() } catch ({ stack }) { globalThis.place = /page\\.js:5:\\d+/.test(stack) }" },
	};
	for (const bool with_bytecode : { true, false }) {
		MemoryResources resources;
		for (const auto &[path, source] : sources) {
			resources.files.emplace(path, with_bytecode ? stand_in : source);
			if (with_bytecode) {
				resources.files.emplace(
						path + std::string(godot_js_runtime::BYTECODE_SUFFIX),
						bytecode_of(source, path, stand_in));
			}
		}
		RecordingConsole console;
		RuntimeHost runtime(resources, console, leak_checked_options());
		expect_ok(runtime.evaluate_module("res://dist/app.js"), "entry module");
		expect(runtime.bytecode_module_count() == (with_bytecode ? 3U : 0U),
				"a page that nothing opened yet is in memory");
		expect(evaluated(runtime, "report") == "3 function true",
				"the modules gave another result: " + evaluated(runtime, "report"));
		expect_ok(runtime.evaluate_script("open()", "res://open.js"), "import() of a page");
		expect_ok(runtime.pump_jobs(), "jobs of import()");
		expect(runtime.bytecode_module_count() == (with_bytecode ? 4U : 0U), "the page has no bytecode");
		expect(evaluated(runtime, "page") == "page 9 Module",
				"the page gave another result: " + evaluated(runtime, "page"));
		expect(evaluated(runtime, "place") == "true", "the page has other error locations");
		expect(console.messages.empty(), "the modules with bytecode gave a warning");
	}

	// Bytecode of the other format is of no use.
	const std::string path = "res://dist/app.js";
	const std::string module = "export default 1; globalThis.report = 'from the source'";
	MemoryResources resources;
	resources.files = {
		{ path, module },
		{ path + std::string(godot_js_runtime::BYTECODE_SUFFIX),
				bytecode_of("/*! godot-js-runtime:format=commonjs */", path, module) },
	};
	RecordingConsole console;
	RuntimeHost runtime(resources, console, leak_checked_options());
	expect_ok(runtime.evaluate_module(path), "module with the bytecode of a bundle");
	expect(evaluated(runtime, "report") == "from the source", "the source did not run");
	expect(console.messages.size() == 1 &&
					console.messages[0].text.find("another module format") != std::string::npos,
			"no warning about the other format");
}

} // namespace

void test_text_decoder() {
	MemoryResources resources;
	RecordingConsole console;
	RuntimeHost runtime(resources, console, leak_checked_options());
	evaluated(runtime,
			"globalThis.decode = globalThis[Symbol.for('godot-js-runtime.decodeUtf8')];"
			"globalThis.read = (...bytes) => String(decode(new Uint8Array(bytes)))");
	expect(evaluated(runtime, "read()") == "", "an empty array is no empty text");
	expect(evaluated(runtime, "decode(new Uint8Array([0x78, 0x61, 0, 0x62, 0x79]).subarray(1, 4)) === 'a\\0b'") == "true",
			"the decoder does not keep to its part of the buffer");
	expect(evaluated(runtime,
				   "read(0xef, 0xbb, 0xbf, 0xe6, 0xbc, 0xa2, 0xc3, 0xa9, 0xf0, 0x9f, 0x98, 0x80)"
				   " === '\\ufeff\\u6f22\\u00e9\\ud83d\\ude00'") == "true",
			"the decoder changes valid text");
	for (const char *bytes : {
				 "0x80",
				 "0xc0, 0xaf",
				 "0xc3",
				 "0xe0, 0x80, 0x80",
				 "0xed, 0xa0, 0x80",
				 "0xe6, 0xbc",
				 "0xe6, 0xbc, 0x41",
				 "0xf0, 0x80, 0x80, 0x80",
				 "0xf4, 0x90, 0x80, 0x80",
				 "0xf5, 0x80, 0x80, 0x80",
				 "0x41, 0x41, 0x41, 0x41, 0x41, 0x41, 0x41, 0x41, 0xff",
		 }) {
		expect(evaluated(runtime, std::string("read(") + bytes + ")") == "null",
				std::string("the decoder takes ") + bytes);
	}
	expect(evaluated(runtime, "try { decode('text') } catch (error) { error.name }") == "TypeError",
			"the decoder takes something else than bytes");
}

int main() {
	const std::vector<std::pair<std::string, std::function<void()>>> tests = {
		{ "evaluation, exceptions, console, features", test_evaluation_exceptions_console_and_features },
		{ "Promises, interrupt, memory, job limits", test_promises_interrupt_memory_and_job_limits },
		{ "execution limit counts JavaScript only", test_execution_limit_counts_javascript_only },
		{ "nested pump keeps the outer execution", test_nested_pump_keeps_the_outer_execution },
		{ "Promise jobs run after the outermost call", test_promise_jobs_run_when_the_outermost_call_ends },
		{ "the busy listener runs in the middle of a script", test_busy_listener_runs_in_the_middle_of_a_script },
		{ "Promise job limit after a call", test_promise_job_limit_after_a_call },
		{ "unhandled rejections after the jobs", test_unhandled_rejections_are_reported_after_the_jobs },
		{ "collection of new objects keeps what lives", test_collection_of_new_objects_keeps_what_lives },
		{ "garbage collection waits for idle time", test_garbage_collection_waits_for_idle_time },
		{ "the text decoder", test_text_decoder },
		{ "module resolution", test_module_resolution },
		{ "ESM, JSON, cycles, cache, bad paths", test_esm_json_cycles_cache_and_bad_paths },
		{ "CommonJS, JSON, cycles, cache, Vite chunks", test_commonjs_json_cycles_cache_and_vite_chunks },
		{ "CommonJS bytecode and fallback", test_commonjs_bytecode_and_fallback },
		{ "bytecode of ES modules", test_es_module_bytecode },
		{ "source maps and fallback", test_source_maps_and_fallback },
		{ "deterministic teardown", test_deterministic_teardown },
	};

	for (const auto &test : tests) {
		test.second();
		std::cout << "[native-test] PASS " << test.first << '\n';
	}
	std::cout << "[native-test] PASS all " << tests.size() << " groups\n";
	return EXIT_SUCCESS;
}
