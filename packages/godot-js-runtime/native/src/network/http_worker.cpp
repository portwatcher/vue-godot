#include "godot_js_runtime/network/http_worker.hpp"

#ifndef WEB_ENABLED

#include <algorithm>
#include <utility>

#include <godot_cpp/classes/engine.hpp>
#include <godot_cpp/classes/stream_peer_tls.hpp>
#include <godot_cpp/core/class_db.hpp>
#include <godot_cpp/variant/callable.hpp>
#include <godot_cpp/variant/utility_functions.hpp>

#include "godot_js_runtime/runtime/runtime_project_settings.hpp"
#include "godot_js_runtime/runtime/string_conversion.hpp"

namespace godot_js_runtime {

namespace {

using Milliseconds = std::chrono::milliseconds;

constexpr Milliseconds FOREVER = Milliseconds::max();
constexpr Milliseconds AT_ONCE{ 0 };

// As browsers do for HTTP/1.1.
constexpr int CONNECTIONS_PER_ORIGIN = 6;
constexpr size_t MAX_IDLE_CONNECTIONS = 16;
constexpr std::chrono::seconds MAX_IDLE_TIME{ 30 };

// HTTPClient sends a body itself, but only one write in each poll.
constexpr int64_t DIRECT_WRITE_THRESHOLD = 16 * 1024;
constexpr int64_t WRITE_CHUNK_SIZE = 64 * 1024;
// Bytes of one request before the others get their turn.
constexpr int64_t TURN_SIZE = 256 * 1024;
// Bytes that wait for the script before the worker stops to read.
constexpr int64_t MAX_WAITING_BYTES = 1024 * 1024;

// The script gets one answer after the other for this long in a frame.
constexpr Milliseconds FRAME_SHARE{ 5 };
constexpr Milliseconds NEXT_FRAME{ 4 };

// Godot cannot wait for a socket, so the worker looks at it again and again:
// often at first, and then after a twentieth of the time that it waits by now.
Milliseconds look_again_after(std::chrono::steady_clock::time_point since) {
	const auto waited = std::chrono::duration_cast<Milliseconds>(
			std::chrono::steady_clock::now() - since);
	const Milliseconds longest{ waited > std::chrono::seconds(5) ? 40 : 10 };
	return std::clamp(waited / 20, Milliseconds(1), longest);
}

struct HeaderLine {
	godot::String name;
	godot::String value;
};

// Connects since the first script began to load, until `fetch()` takes it.
godot::Ref<GodotJavaScriptHttp> early;
bool has_connected_early = false;

// After the handshake a server of TLS 1.3 sends tickets, mostly one or two. They
// are an error when Godot reads the response, but a poll of the stream takes one.
constexpr int MAX_TICKETS = 4;

void poll_connected(const godot::Ref<godot::HTTPClient> &client) {
	const godot::Ref<godot::StreamPeerTLS> stream = client->get_connection();
	for (int count = 0; stream.is_valid() && count < MAX_TICKETS; count++) {
		stream->poll();
	}
	client->poll();
}

HeaderLine parse_header(const godot::String &line) {
	const int64_t colon = line.find(":");
	return {
		line.substr(0, colon).strip_edges().to_lower(),
		colon < 0 ? godot::String() : line.substr(colon + 1).strip_edges(),
	};
}

} // namespace

void GodotJavaScriptHttp::_bind_methods() {
	godot::ClassDB::bind_static_method(
			"GodotJavaScriptHttp",
			godot::D_METHOD("take_early"),
			&GodotJavaScriptHttp::take_early);
	godot::ClassDB::bind_method(
			godot::D_METHOD("preconnect", "host", "port", "tls"),
			&GodotJavaScriptHttp::preconnect);
	godot::ClassDB::bind_method(
			godot::D_METHOD("send", "host", "port", "tls", "method", "path", "headers", "body"),
			&GodotJavaScriptHttp::send);
	godot::ClassDB::bind_method(
			godot::D_METHOD("get_head", "id"),
			&GodotJavaScriptHttp::get_head);
	godot::ClassDB::bind_method(
			godot::D_METHOD("read", "id"),
			&GodotJavaScriptHttp::read);
	godot::ClassDB::bind_method(
			godot::D_METHOD("drop", "id"),
			&GodotJavaScriptHttp::drop);
	godot::ClassDB::bind_method(
			godot::D_METHOD("get_connection_count"),
			&GodotJavaScriptHttp::get_connection_count);
	godot::ClassDB::bind_method(
			godot::D_METHOD("get_request_count"),
			&GodotJavaScriptHttp::get_request_count);
	godot::ClassDB::bind_method(
			godot::D_METHOD("_run"),
			&GodotJavaScriptHttp::_run);
	godot::ClassDB::bind_method(
			godot::D_METHOD("_flush"),
			&GodotJavaScriptHttp::_flush);
	ADD_SIGNAL(godot::MethodInfo(
			"changed",
			godot::PropertyInfo(godot::Variant::INT, "id"),
			godot::PropertyInfo(godot::Variant::INT, "stage"),
			godot::PropertyInfo(godot::Variant::STRING, "error")));
	BIND_CONSTANT(STAGE_BODY);
	BIND_CONSTANT(STAGE_DONE);
	BIND_CONSTANT(STAGE_FAILED);
}

GodotJavaScriptHttp::~GodotJavaScriptHttp() {
	if (thread.is_null()) {
		return;
	}
	{
		std::lock_guard<std::mutex> lock(mutex);
		stops = true;
		condition.notify_one();
	}
	thread->wait_to_finish();
}

// ---------------------------------------------------------------------------
// Main thread
// ---------------------------------------------------------------------------

void GodotJavaScriptHttp::connect_early() {
	if (has_connected_early || godot::Engine::get_singleton()->is_editor_hint()) {
		return;
	}
	has_connected_early = true;
	for (const godot::String &address : preconnect_origins_from_project_settings()) {
		const bool tls = address.begins_with("https://");
		const godot::String origin = address.trim_prefix(tls ? "https://" : "http://").trim_suffix("/");
		// The last colon of `[::1]` belongs to the address.
		const int64_t colon = origin.rfind(":");
		const bool has_port = colon > origin.rfind("]");
		const godot::String host = has_port ? origin.substr(0, colon) : origin;
		if ((!tls && !address.begins_with("http://")) || host.is_empty() || host.contains("/")) {
			godot::UtilityFunctions::push_warning(
					"godot-js-runtime cannot connect early to ", address, ", which is not an origin");
			continue;
		}
		if (early.is_null()) {
			early.instantiate();
		}
		early->preconnect(
				host.trim_prefix("[").trim_suffix("]"),
				has_port ? origin.substr(colon + 1).to_int() : (tls ? 443 : 80),
				tls);
	}
}

godot::Ref<GodotJavaScriptHttp> GodotJavaScriptHttp::take_early() {
	return std::exchange(early, {});
}

GodotJavaScriptHttp::ExchangePointer GodotJavaScriptHttp::make_exchange(
		const godot::String &host,
		int64_t port,
		bool tls) {
	ExchangePointer exchange = std::make_shared<Exchange>();
	exchange->host = host;
	exchange->port = static_cast<int32_t>(port);
	exchange->tls = tls;
	exchange->origin = (tls ? "s" : "p") + std::to_string(port) + standard_string(host);
	return exchange;
}

void GodotJavaScriptHttp::hand_over(ExchangePointer exchange) {
	if (thread.is_null()) {
		thread.instantiate();
		thread->start(godot::Callable(this, "_run"));
	}
	arrivals.push_back(std::move(exchange));
	wake();
}

void GodotJavaScriptHttp::preconnect(const godot::String &host, int64_t port, bool tls) {
	ExchangePointer exchange = make_exchange(host, port, tls);
	exchange->only_connects = true;
	std::lock_guard<std::mutex> lock(mutex);
	hand_over(std::move(exchange));
}

int64_t GodotJavaScriptHttp::send(
		const godot::String &host,
		int64_t port,
		bool tls,
		int64_t method,
		const godot::String &path,
		const godot::PackedStringArray &headers,
		const godot::PackedByteArray &body) {
	ERR_FAIL_INDEX_V(method, godot::HTTPClient::METHOD_MAX, 0);
	ExchangePointer exchange = make_exchange(host, port, tls);
	exchange->method = static_cast<godot::HTTPClient::Method>(method);
	exchange->path = path;
	exchange->headers = headers;
	exchange->body = body;

	// A range counts the bytes of the packed form, so as in browsers it is not packed then.
	exchange->asks_for_gzip = true;
	for (const godot::String &line : headers) {
		const godot::String name = parse_header(line).name;
		if (name == "accept-encoding" || name == "range") {
			exchange->asks_for_gzip = false;
		}
	}
	if (exchange->asks_for_gzip) {
		exchange->headers.push_back("accept-encoding: gzip");
	}

	std::lock_guard<std::mutex> lock(mutex);
	exchange->id = ++last_id;
	exchanges.emplace(exchange->id, exchange);
	hand_over(std::move(exchange));
	return last_id;
}

godot::Array GodotJavaScriptHttp::get_head(int64_t id) {
	godot::Array head;
	std::lock_guard<std::mutex> lock(mutex);
	const auto found = exchanges.find(id);
	if (found != exchanges.end() && found->second->status != 0) {
		head.push_back(found->second->status);
		head.push_back(found->second->response_headers);
	}
	return head;
}

godot::PackedByteArray GodotJavaScriptHttp::read(int64_t id) {
	godot::PackedByteArray bytes;
	std::lock_guard<std::mutex> lock(mutex);
	const auto found = exchanges.find(id);
	if (found == exchanges.end()) {
		return bytes;
	}
	std::swap(bytes, found->second->arrived);
	if (bytes.size() >= MAX_WAITING_BYTES) {
		wake();
	}
	return bytes;
}

void GodotJavaScriptHttp::drop(int64_t id) {
	std::lock_guard<std::mutex> lock(mutex);
	const auto found = exchanges.find(id);
	if (found == exchanges.end()) {
		return;
	}
	found->second->dropped = true;
	exchanges.erase(found);
	wake();
}

int64_t GodotJavaScriptHttp::get_connection_count() const {
	return connection_count;
}

int64_t GodotJavaScriptHttp::get_request_count() {
	std::lock_guard<std::mutex> lock(mutex);
	return static_cast<int64_t>(exchanges.size());
}

// Tells the script of one request. The next one gets a deferred call of its own,
// which comes after the promises that this one starts.
void GodotJavaScriptHttp::_flush() {
	const uint64_t frame = godot::Engine::get_singleton()->get_process_frames();
	const Clock::time_point now = Clock::now();
	if (frame != flush_frame) {
		flush_frame = frame;
		flush_start = now;
	}
	int64_t id = 0;
	Stage stage = STAGE_BODY;
	godot::String error;
	bool has_more = false;
	{
		std::lock_guard<std::mutex> lock(mutex);
		if (now - flush_start > FRAME_SHARE) {
			flush_waits = true;
			flush_at = now + NEXT_FRAME;
			wake();
			return;
		}
		while (id == 0 && !announcements.empty()) {
			const auto found = exchanges.find(announcements.front());
			announcements.pop_front();
			if (found == exchanges.end()) {
				continue;
			}
			Exchange &exchange = *found->second;
			id = exchange.id;
			stage = exchange.stage;
			error = exchange.error;
			exchange.announced = false;
			if (stage == STAGE_FAILED) {
				exchanges.erase(found);
			}
		}
		has_more = !announcements.empty();
		flush_is_due = has_more;
	}
	if (id != 0) {
		emit_signal("changed", id, static_cast<int64_t>(stage), error);
	}
	if (has_more) {
		call_deferred("_flush");
	}
}

// ---------------------------------------------------------------------------
// Both threads, with the mutex
// ---------------------------------------------------------------------------

void GodotJavaScriptHttp::announce(Exchange &exchange) {
	if (exchange.announced || exchange.dropped || exchange.only_connects) {
		return;
	}
	exchange.announced = true;
	announcements.push_back(exchange.id);
	if (!flush_is_due) {
		flush_is_due = true;
		call_deferred("_flush");
	}
}

void GodotJavaScriptHttp::wake() {
	has_news_for_worker = true;
	condition.notify_one();
}

// ---------------------------------------------------------------------------
// Worker
// ---------------------------------------------------------------------------

void GodotJavaScriptHttp::_run() {
	tls_options = godot::TLSOptions::client();
	std::unique_lock<std::mutex> lock(mutex);
	while (!stops) {
		has_news_for_worker = false;
		std::move(arrivals.begin(), arrivals.end(), std::back_inserter(running));
		arrivals.clear();
		lock.unlock();

		Duration pause = close_old_connections();
		for (const ExchangePointer &exchange : running) {
			pause = std::min(pause, advance(*exchange));
		}
		running.erase(
				std::remove_if(
						running.begin(),
						running.end(),
						[](const ExchangePointer &exchange) { return exchange->step == Step::OVER; }),
				running.end());

		lock.lock();
		if (flush_waits) {
			const Duration left = std::chrono::duration_cast<Duration>(flush_at - Clock::now());
			if (left <= AT_ONCE) {
				flush_waits = false;
				call_deferred("_flush");
			} else {
				pause = std::min(pause, left);
			}
		}
		const auto has_work = [this]() { return stops || has_news_for_worker; };
		if (pause == FOREVER) {
			condition.wait(lock, has_work);
		} else if (pause > AT_ONCE) {
			condition.wait_for(lock, pause, has_work);
		}
	}
	lock.unlock();

	for (const ExchangePointer &exchange : running) {
		release(*exchange, false);
	}
	running.clear();
	for (const Connection &connection : idle) {
		connection.client->close();
	}
	idle.clear();
	tls_options.unref();
}

GodotJavaScriptHttp::Duration GodotJavaScriptHttp::advance(Exchange &exchange) {
	if (exchange.dropped) {
		release(exchange, false);
		exchange.step = Step::OVER;
		return AT_ONCE;
	}
	switch (exchange.step) {
		case Step::WAITING:
			return open(exchange);
		case Step::CONNECTING:
			return wait_for_connection(exchange);
		case Step::SENDING:
			return send_body(exchange);
		case Step::ASKING:
			return wait_for_head(exchange);
		case Step::READING:
			return receive_body(exchange);
		case Step::OVER:
			break;
	}
	return FOREVER;
}

GodotJavaScriptHttp::Duration GodotJavaScriptHttp::open(Exchange &exchange) {
	// The one that was used last is the least likely to be closed by now.
	const bool takes_any = !exchange.wants_new_connection && !exchange.only_connects;
	for (size_t index = idle.size(); index-- > 0 && takes_any;) {
		if (idle[index].origin != exchange.origin) {
			continue;
		}
		const godot::Ref<godot::HTTPClient> client = idle[index].client;
		idle.erase(idle.begin() + static_cast<std::ptrdiff_t>(index));
		poll_connected(client);
		if (client->get_status() != godot::HTTPClient::STATUS_CONNECTED) {
			client->close();
			continue;
		}
		exchange.client = client;
		exchange.reused = true;
		busy[exchange.origin]++;
		return send_request(exchange);
	}

	if (takes_any && take_over(exchange)) {
		return wait_for_connection(exchange);
	}

	// Another look comes as soon as one of them is free.
	if (busy[exchange.origin] >= CONNECTIONS_PER_ORIGIN) {
		if (exchange.only_connects) {
			exchange.step = Step::OVER;
		}
		return FOREVER;
	}
	exchange.client.instantiate();
	exchange.reused = false;
	busy[exchange.origin]++;
	connection_count++;
	const godot::Error error = exchange.client->connect_to_host(
			exchange.host,
			exchange.port,
			exchange.tls ? tls_options : godot::Ref<godot::TLSOptions>());
	if (error != godot::OK) {
		return fail(exchange, "connect_to_host failed (error " + godot::String::num_int64(error) + ")");
	}
	exchange.step = Step::CONNECTING;
	exchange.last_progress = Clock::now();
	return wait_for_connection(exchange);
}

// Takes a connection that `preconnect()` has begun.
bool GodotJavaScriptHttp::take_over(Exchange &exchange) {
	for (const ExchangePointer &other : running) {
		if (!other->only_connects || other->step != Step::CONNECTING || other->origin != exchange.origin) {
			continue;
		}
		exchange.client = std::exchange(other->client, {});
		exchange.step = Step::CONNECTING;
		exchange.last_progress = other->last_progress;
		// When it fails, the request tries one of its own.
		exchange.reused = true;
		other->step = Step::OVER;
		return true;
	}
	return false;
}

GodotJavaScriptHttp::Duration GodotJavaScriptHttp::wait_for_connection(Exchange &exchange) {
	exchange.client->poll();
	const godot::HTTPClient::Status status = exchange.client->get_status();
	switch (status) {
		case godot::HTTPClient::STATUS_CONNECTED:
			if (exchange.only_connects) {
				release(exchange, true);
				exchange.step = Step::OVER;
				return AT_ONCE;
			}
			return send_request(exchange);
		case godot::HTTPClient::STATUS_RESOLVING:
		case godot::HTTPClient::STATUS_CONNECTING:
			return look_again_after(exchange.last_progress);
		case godot::HTTPClient::STATUS_CANT_RESOLVE:
			return lose(exchange, "DNS resolution failed for " + exchange.host);
		case godot::HTTPClient::STATUS_CANT_CONNECT:
			return lose(exchange, "connection refused by " + exchange.host);
		case godot::HTTPClient::STATUS_TLS_HANDSHAKE_ERROR:
			return lose(exchange, "TLS handshake failed with " + exchange.host);
		default:
			return lose(
					exchange,
					"connection to " + exchange.host + " failed (status " + godot::String::num_int64(status) + ")");
	}
}

GodotJavaScriptHttp::Duration GodotJavaScriptHttp::send_request(Exchange &exchange) {
	const bool is_large = exchange.body.size() > DIRECT_WRITE_THRESHOLD;
	godot::PackedStringArray headers = exchange.headers;
	if (is_large) {
		headers.push_back("content-length: " + godot::String::num_int64(exchange.body.size()));
	}
	const godot::Error error = exchange.client->request_raw(
			exchange.method,
			exchange.path,
			headers,
			is_large ? godot::PackedByteArray() : exchange.body);
	if (error != godot::OK) {
		return lose(exchange, "request failed (error " + godot::String::num_int64(error) + ")");
	}
	exchange.sent = is_large ? 0 : exchange.body.size();
	exchange.step = is_large ? Step::SENDING : Step::ASKING;
	exchange.last_progress = Clock::now();
	return advance(exchange);
}

GodotJavaScriptHttp::Duration GodotJavaScriptHttp::send_body(Exchange &exchange) {
	for (int64_t written = 0; exchange.sent < exchange.body.size(); ) {
		poll_connected(exchange.client);
		// The server can answer before it has everything, for example with 413.
		if (exchange.client->has_response()) {
			break;
		}
		if (exchange.client->get_status() != godot::HTTPClient::STATUS_REQUESTING) {
			return lose(exchange, "connection lost while sending the body");
		}
		if (written >= TURN_SIZE) {
			return AT_ONCE;
		}
		const godot::Array result = exchange.client->get_connection()->put_partial_data(
				exchange.body.slice(exchange.sent, exchange.sent + WRITE_CHUNK_SIZE));
		const int64_t error = result[0];
		const int64_t size = result[1];
		if (error != godot::OK) {
			return lose(exchange, "connection lost while sending (error " + godot::String::num_int64(error) + ")");
		}
		if (size == 0) {
			return look_again_after(exchange.last_progress);
		}
		exchange.sent += size;
		written += size;
		exchange.last_progress = Clock::now();
	}
	exchange.step = Step::ASKING;
	return wait_for_head(exchange);
}

GodotJavaScriptHttp::Duration GodotJavaScriptHttp::wait_for_head(Exchange &exchange) {
	if (!exchange.client->has_response()) {
		poll_connected(exchange.client);
	}
	if (exchange.client->has_response()) {
		return receive_head(exchange);
	}
	if (exchange.client->get_status() != godot::HTTPClient::STATUS_REQUESTING) {
		return lose(exchange, "connection lost while waiting for the response");
	}
	return look_again_after(exchange.last_progress);
}

GodotJavaScriptHttp::Duration GodotJavaScriptHttp::receive_head(Exchange &exchange) {
	const int status = exchange.client->get_response_code();
	const godot::PackedStringArray lines = exchange.client->get_response_headers();
	for (const godot::String &line : lines) {
		const HeaderLine header = parse_header(line);
		const godot::String value = header.value.to_lower();
		if (header.name == "content-length") {
			exchange.expected = value.to_int();
		} else if (header.name == "transfer-encoding") {
			exchange.has_chunks = value.contains("chunked");
		} else if (header.name == "connection") {
			exchange.keeps_connection = !value.contains("close");
		} else if (header.name == "content-encoding" && exchange.asks_for_gzip && value.ends_with("gzip")) {
			exchange.inflate.instantiate();
			exchange.inflate->start_decompression();
		}
	}
	{
		std::lock_guard<std::mutex> lock(mutex);
		exchange.status = status;
		exchange.response_headers = lines;
	}
	if (exchange.method == godot::HTTPClient::METHOD_HEAD || status == 204 || status == 304) {
		return finish(exchange);
	}
	exchange.step = Step::READING;
	exchange.last_progress = Clock::now();
	// Most bodies are short and come with the head. Then the script hears of both at once.
	const Duration pause = receive_body(exchange);
	std::lock_guard<std::mutex> lock(mutex);
	announce(exchange);
	return pause;
}

GodotJavaScriptHttp::Duration GodotJavaScriptHttp::receive_body(Exchange &exchange) {
	for (int64_t turn = 0; turn < TURN_SIZE;) {
		{
			std::lock_guard<std::mutex> lock(mutex);
			if (exchange.arrived.size() >= MAX_WAITING_BYTES) {
				return FOREVER;
			}
		}
		godot::PackedByteArray chunk;
		if (exchange.client->get_status() == godot::HTTPClient::STATUS_BODY) {
			chunk = exchange.client->read_response_body_chunk();
		}
		if (chunk.is_empty()) {
			const godot::HTTPClient::Status status = exchange.client->get_status();
			if (status == godot::HTTPClient::STATUS_BODY) {
				return look_again_after(exchange.last_progress);
			}
			// A server that closes the connection is a normal end only when the
			// response did not announce its length.
			const bool is_cut = status == godot::HTTPClient::STATUS_CONNECTION_ERROR ||
					(status == godot::HTTPClient::STATUS_DISCONNECTED &&
							(exchange.has_chunks || exchange.received < exchange.expected));
			return is_cut
					? fail(exchange, "connection lost while reading the body")
					: finish(exchange);
		}
		turn += chunk.size();
		exchange.received += chunk.size();
		exchange.last_progress = Clock::now();
		if (exchange.inflate.is_valid() && !unpack(exchange, chunk)) {
			return fail(exchange, "the body is not valid gzip data");
		}
		std::lock_guard<std::mutex> lock(mutex);
		if (exchange.arrived.is_empty()) {
			exchange.arrived = chunk;
		} else {
			exchange.arrived.append_array(chunk);
		}
		announce(exchange);
	}
	return AT_ONCE;
}

// Replaces `bytes` with what they are when unpacked.
bool GodotJavaScriptHttp::unpack(Exchange &exchange, godot::PackedByteArray &bytes) {
	godot::PackedByteArray result;
	for (int64_t offset = 0; offset < bytes.size();) {
		const godot::Array written = exchange.inflate->put_partial_data(
				offset == 0 ? bytes : bytes.slice(offset));
		const int64_t error = written[0];
		const int64_t size = written[1];
		const int32_t available = exchange.inflate->get_available_bytes();
		if (error != godot::OK || (size == 0 && available == 0)) {
			return false;
		}
		offset += size;
		if (available > 0) {
			const godot::Array read = exchange.inflate->get_data(available);
			result.append_array(read[1]);
		}
	}
	bytes = result;
	return true;
}

GodotJavaScriptHttp::Duration GodotJavaScriptHttp::finish(Exchange &exchange) {
	release(exchange, exchange.keeps_connection && exchange.sent == exchange.body.size());
	exchange.step = Step::OVER;
	std::lock_guard<std::mutex> lock(mutex);
	exchange.stage = STAGE_DONE;
	announce(exchange);
	return AT_ONCE;
}

GodotJavaScriptHttp::Duration GodotJavaScriptHttp::fail(Exchange &exchange, const godot::String &reason) {
	release(exchange, false);
	exchange.step = Step::OVER;
	std::lock_guard<std::mutex> lock(mutex);
	exchange.stage = STAGE_FAILED;
	exchange.error = reason;
	announce(exchange);
	return AT_ONCE;
}

// The server can close an old connection just when a request comes. As browsers
// do, the request then goes over a new one.
GodotJavaScriptHttp::Duration GodotJavaScriptHttp::lose(Exchange &exchange, const godot::String &reason) {
	if (!exchange.reused) {
		return fail(exchange, reason);
	}
	release(exchange, false);
	exchange.wants_new_connection = true;
	exchange.step = Step::WAITING;
	return AT_ONCE;
}

void GodotJavaScriptHttp::release(Exchange &exchange, bool can_stay) {
	if (exchange.client.is_null()) {
		return;
	}
	const auto count = busy.find(exchange.origin);
	if (--count->second == 0) {
		busy.erase(count);
	}
	if (can_stay && exchange.client->get_status() == godot::HTTPClient::STATUS_CONNECTED) {
		if (idle.size() >= MAX_IDLE_CONNECTIONS) {
			idle.front().client->close();
			idle.erase(idle.begin());
		}
		idle.push_back({ exchange.origin, exchange.client, std::chrono::system_clock::now() });
	} else {
		exchange.client->close();
	}
	exchange.client.unref();
}

// Returns the time until the next one is too old.
GodotJavaScriptHttp::Duration GodotJavaScriptHttp::close_old_connections() {
	const auto now = std::chrono::system_clock::now();
	Duration pause = FOREVER;
	for (size_t index = idle.size(); index-- > 0;) {
		const auto age = std::chrono::duration_cast<Duration>(now - idle[index].idle_since);
		if (age < AT_ONCE || age >= MAX_IDLE_TIME) {
			idle[index].client->close();
			idle.erase(idle.begin() + static_cast<std::ptrdiff_t>(index));
		} else {
			pause = std::min(pause, MAX_IDLE_TIME - age);
		}
	}
	return pause;
}

} // namespace godot_js_runtime

#endif // WEB_ENABLED
