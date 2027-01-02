#ifndef GODOT_JS_RUNTIME_HTTP_WORKER_HPP
#define GODOT_JS_RUNTIME_HTTP_WORKER_HPP

// Godot has no sockets on the Web, where a request goes through the browser.
#ifndef WEB_ENABLED

#include <atomic>
#include <chrono>
#include <condition_variable>
#include <cstdint>
#include <deque>
#include <memory>
#include <mutex>
#include <string>
#include <unordered_map>
#include <vector>

#include <godot_cpp/classes/http_client.hpp>
#include <godot_cpp/classes/ref_counted.hpp>
#include <godot_cpp/classes/stream_peer_gzip.hpp>
#include <godot_cpp/classes/thread.hpp>
#include <godot_cpp/classes/tls_options.hpp>
#include <godot_cpp/variant/array.hpp>
#include <godot_cpp/variant/packed_byte_array.hpp>
#include <godot_cpp/variant/packed_string_array.hpp>
#include <godot_cpp/variant/string.hpp>

namespace godot_js_runtime {

// HTTP requests on a thread of their own, over connections that stay open for
// the next request. `fetch()` of @vue-godot/browser uses it.
//
// All methods belong to the main thread, and the `changed` signal comes there.
class GodotJavaScriptHttp : public godot::RefCounted {
	GDCLASS(GodotJavaScriptHttp, godot::RefCounted)

public:
	// What `changed` says about a request.
	enum Stage {
		// The head is there. The body can have more bytes now.
		STAGE_BODY = 1,
		// Everything is there.
		STAGE_DONE = 2,
		STAGE_FAILED = 3,
	};

	GodotJavaScriptHttp() = default;
	~GodotJavaScriptHttp() override;

	// Connects to the origins of the project setting, only the first time.
	static void connect_early();
	// The object behind `connect_early()`, for the first who asks. Then null.
	static godot::Ref<GodotJavaScriptHttp> take_early();

	// Opens a connection for a request that comes soon.
	void preconnect(const godot::String &host, int64_t port, bool tls);
	// Starts a request and returns its number.
	int64_t send(
			const godot::String &host,
			int64_t port,
			bool tls,
			int64_t method,
			const godot::String &path,
			const godot::PackedStringArray &headers,
			const godot::PackedByteArray &body);
	// Status and header lines. Empty before they are there.
	godot::Array get_head(int64_t id);
	// The bytes of the body that arrived since the last call. The worker reads
	// on only while the script takes them.
	godot::PackedByteArray read(int64_t id);
	// Forgets a request. One that still runs stops.
	void drop(int64_t id);
	// Connections opened so far, and requests that the object knows.
	int64_t get_connection_count() const;
	int64_t get_request_count();

protected:
	static void _bind_methods();

private:
	using Clock = std::chrono::steady_clock;
	using Duration = std::chrono::milliseconds;

	enum class Step {
		WAITING,
		CONNECTING,
		SENDING,
		ASKING,
		READING,
		OVER,
	};

	struct Connection {
		std::string origin;
		godot::Ref<godot::HTTPClient> client;
		// By the clock on the wall: the other one stands still while a phone
		// sleeps, and then no server waits that long.
		std::chrono::system_clock::time_point idle_since;
	};

	struct Exchange {
		int64_t id = 0;

		// Fixed when the worker gets it.
		godot::String host;
		int32_t port = 0;
		bool tls = false;
		godot::HTTPClient::Method method = godot::HTTPClient::METHOD_GET;
		godot::String path;
		godot::PackedStringArray headers;
		godot::PackedByteArray body;
		bool asks_for_gzip = false;
		std::string origin;
		// It asks nothing. A request takes its connection over, also when that
		// is not ready yet.
		bool only_connects = false;
		std::atomic_bool dropped = false;

		// Only the worker uses these.
		Step step = Step::WAITING;
		Clock::time_point last_progress;
		godot::Ref<godot::HTTPClient> client;
		godot::Ref<godot::StreamPeerGZIP> inflate;
		bool reused = false;
		bool wants_new_connection = false;
		bool keeps_connection = true;
		bool has_chunks = false;
		int64_t sent = 0;
		int64_t expected = -1;
		int64_t received = 0;

		// Behind the mutex.
		int status = 0;
		godot::PackedStringArray response_headers;
		godot::PackedByteArray arrived;
		Stage stage = STAGE_BODY;
		godot::String error;
		bool announced = false;
	};
	using ExchangePointer = std::shared_ptr<Exchange>;

	static ExchangePointer make_exchange(const godot::String &host, int64_t port, bool tls);
	// Wants the mutex.
	void hand_over(ExchangePointer exchange);

	void _run();
	void _flush();

	// On the worker. They return how long it can sleep before the next look.
	Duration advance(Exchange &exchange);
	Duration open(Exchange &exchange);
	bool take_over(Exchange &exchange);
	Duration wait_for_connection(Exchange &exchange);
	Duration send_request(Exchange &exchange);
	Duration send_body(Exchange &exchange);
	Duration wait_for_head(Exchange &exchange);
	Duration receive_head(Exchange &exchange);
	Duration receive_body(Exchange &exchange);
	Duration finish(Exchange &exchange);
	Duration fail(Exchange &exchange, const godot::String &reason);
	// For a connection that ended before the answer.
	Duration lose(Exchange &exchange, const godot::String &reason);
	bool unpack(Exchange &exchange, godot::PackedByteArray &bytes);
	void release(Exchange &exchange, bool can_stay);
	Duration close_old_connections();

	// Both want the mutex.
	void announce(Exchange &exchange);
	void wake();

	std::mutex mutex;
	std::condition_variable condition;
	bool stops = false;
	bool has_news_for_worker = false;
	bool flush_is_due = false;
	// The script used up its share of this frame. The rest comes in a later one.
	bool flush_waits = false;
	Clock::time_point flush_at;
	std::vector<ExchangePointer> arrivals;
	std::deque<int64_t> announcements;
	std::unordered_map<int64_t, ExchangePointer> exchanges;
	int64_t last_id = 0;

	godot::Ref<godot::Thread> thread;

	// Only the worker uses these.
	std::vector<ExchangePointer> running;
	std::vector<Connection> idle;
	std::unordered_map<std::string, int> busy;
	godot::Ref<godot::TLSOptions> tls_options;

	std::atomic<int64_t> connection_count = 0;

	// Only the main thread uses these.
	uint64_t flush_frame = 0;
	Clock::time_point flush_start;
};

} // namespace godot_js_runtime

#endif // WEB_ENABLED

#endif // GODOT_JS_RUNTIME_HTTP_WORKER_HPP
