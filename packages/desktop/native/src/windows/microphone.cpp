// Microphone capture with the wave input: signed mono PCM at 16 kHz, which
// Windows converts from the device's format. The filled buffers come as
// messages of the service window, so no audio thread calls into Godot.
//
// Windows has no permission prompt for a desktop program: one system switch
// (Settings > Privacy > Microphone) allows all of them. "granted" means that
// the switch does not refuse it.
#include "support.h"

#include "../desktop_platform.h"

#include <mmdeviceapi.h>
#include <mmsystem.h>
#include <winrt/Windows.Devices.Enumeration.h>
#include <winrt/Windows.Foundation.h>

#include <godot_cpp/variant/array.hpp>
#include <godot_cpp/variant/packed_vector2_array.hpp>

#include <algorithm>
#include <cmath>
#include <deque>
#include <vector>

using namespace godot;

namespace vgd_windows {

namespace {

constexpr unsigned RATE = 16000;
constexpr ULONGLONG LOST_AFTER_MS = 3000;
// PKEY_Device_FriendlyName, without the library that has it.
constexpr PROPERTYKEY FRIENDLY_NAME = { { 0xa45c254e, 0xdf1c, 0x4efd, { 0x80, 0x20, 0x67, 0xd1, 0x46, 0xa8, 0x50, 0xe0 } }, 14 };

struct Buffer {
	WAVEHDR header{};
	std::vector<int16_t> samples;
};

HWAVEIN g_device = nullptr;
std::vector<Buffer> g_buffers; // never resized while the device is open
size_t g_next = 0;
size_t g_frames = 0;
ULONGLONG g_last_data = 0;
std::wstring g_name; // no Godot type: a global is made before godot-cpp is ready
int64_t g_session = 0; // 0: not running
int64_t g_last_session = 0;
// What the app has not read yet, also after the end of the session.
std::deque<Dictionary> g_items;
size_t g_capacity = 0;
int64_t g_dropped = 0;
int64_t g_dropped_before = 0;
bool g_wake_pending = false;

void wake() {
	if (!g_wake_pending) {
		g_wake_pending = true;
		emit_deferred("microphone_capture_ready", g_last_session);
	}
}

std::wstring id_of(const winrt::com_ptr<IMMDevice> &device) {
	LPWSTR id = nullptr;
	if (!device || FAILED(device->GetId(&id))) {
		return L"";
	}
	const std::wstring result = id;
	CoTaskMemFree(id);
	return result;
}

std::wstring name_of(const winrt::com_ptr<IMMDevice> &device) {
	winrt::com_ptr<IPropertyStore> properties;
	PROPVARIANT name;
	PropVariantInit(&name);
	std::wstring result;
	if (SUCCEEDED(device->OpenPropertyStore(STGM_READ, properties.put())) &&
			SUCCEEDED(properties->GetValue(FRIENDLY_NAME, &name)) && name.vt == VT_LPWSTR) {
		result = name.pwszVal;
	}
	PropVariantClear(&name);
	return result;
}

void close_device() {
	if (g_device == nullptr) {
		return;
	}
	KillTimer(service_window(), TIMER_MICROPHONE);
	waveInReset(g_device);
	for (Buffer &buffer : g_buffers) {
		if (buffer.header.dwFlags & WHDR_PREPARED) {
			waveInUnprepareHeader(g_device, &buffer.header, sizeof(WAVEHDR));
		}
		SecureZeroMemory(buffer.samples.data(), buffer.samples.size() * sizeof(int16_t));
	}
	waveInClose(g_device);
	g_device = nullptr;
	g_buffers.clear();
	g_session = 0;
}

void device_lost() {
	close_device();
	Dictionary event;
	event["kind"] = "event";
	event["event"] = "device-lost";
	g_items.push_back(event);
	wake();
}

void push_block(const Buffer &buffer, size_t count) {
	PackedVector2Array frames;
	frames.resize(static_cast<int64_t>(count));
	Vector2 *out = frames.ptrw();
	double sum = 0;
	float peak = 0;
	for (size_t i = 0; i < count; i++) {
		const float value = buffer.samples[i] / 32768.0f;
		out[i] = Vector2(value, value);
		sum += static_cast<double>(value) * value;
		peak = std::max(peak, std::abs(value));
	}
	while (g_items.size() >= g_capacity) {
		g_items.pop_front();
		g_dropped++;
		g_dropped_before++;
	}
	Dictionary block;
	block["kind"] = "block";
	block["frames"] = frames;
	block["sample_rate"] = static_cast<double>(RATE);
	block["frame_count"] = static_cast<int64_t>(count);
	block["rms"] = std::sqrt(sum / static_cast<double>(count));
	block["peak"] = peak;
	block["dropped_before"] = g_dropped_before;
	g_dropped_before = 0;
	g_items.push_back(block);
}

// Every filled buffer in order. A message of an earlier session finds no
// filled buffer, so its pointer is never read.
void read_buffers() {
	bool any = false;
	while (g_device != nullptr) {
		Buffer &buffer = g_buffers[g_next];
		if (!(buffer.header.dwFlags & WHDR_DONE)) {
			break;
		}
		const size_t count = std::min<size_t>(g_frames, buffer.header.dwBytesRecorded / sizeof(int16_t));
		if (count > 0) {
			push_block(buffer, count);
			any = true;
			g_last_data = GetTickCount64();
		}
		g_next = (g_next + 1) % g_buffers.size();
		if (count == 0 || waveInAddBuffer(g_device, &buffer.header, sizeof(WAVEHDR)) != MMSYSERR_NOERROR) {
			device_lost();
			return;
		}
	}
	if (any) {
		wake();
	}
}

bool denied() {
	using namespace winrt::Windows::Devices::Enumeration;
	try {
		const auto status = DeviceAccessInformation::CreateFromDeviceClass(DeviceClass::AudioCapture).CurrentStatus();
		return status == DeviceAccessStatus::DeniedByUser || status == DeviceAccessStatus::DeniedBySystem;
	} catch (...) {
		// Older or restricted systems still refuse the device when it opens.
		return false;
	}
}

} // namespace

bool microphone_message(UINT message, WPARAM wparam, LPARAM) {
	if (message == MM_WIM_DATA) {
		read_buffers();
		return true;
	}
	if (message == MM_WIM_OPEN || message == MM_WIM_CLOSE) {
		return true;
	}
	if (message == WM_TIMER && wparam == TIMER_MICROPHONE) {
		read_buffers();
		if (g_device != nullptr && GetTickCount64() - g_last_data > LOST_AFTER_MS) {
			device_lost();
		}
		return true;
	}
	return false;
}

void microphone_shutdown() {
	close_device();
	g_items.clear();
	g_name.clear();
}

} // namespace vgd_windows

using namespace vgd_windows;

namespace vgd {

String microphone_status() { return denied() ? "denied" : "granted"; }

Dictionary microphone_request() {
	const String status = microphone_status();
	emit_deferred("microphone_permission_result", status);
	Dictionary result = success();
	result["status"] = status;
	result["pending"] = true;
	return result;
}

Dictionary microphone_capture_start(const Dictionary &options) {
	close_device(); // one capture at a time
	if (denied()) {
		Dictionary result = failure("not-granted");
		result["status"] = "denied";
		return result;
	}
	const double block_ms = std::clamp(double(options.get("block_ms", 20.0)), 5.0, 200.0);
	const double queue_ms = std::clamp(double(options.get("max_queue_ms", 1000.0)), 2 * block_ms, 10000.0);
	WAVEFORMATEX format{ WAVE_FORMAT_PCM, 1, RATE, RATE * 2, 2, 16, 0 };
	const MMRESULT opened = waveInOpen(&g_device, WAVE_MAPPER, &format, reinterpret_cast<DWORD_PTR>(service_window()), 0,
			CALLBACK_WINDOW);
	if (opened != MMSYSERR_NOERROR) {
		g_device = nullptr;
		if (opened == MMSYSERR_NOTENABLED) {
			return failure("not-granted", opened);
		}
		return failure(opened == MMSYSERR_BADDEVICEID || opened == MMSYSERR_NODRIVER ? "no-device" : "start-failed", opened);
	}
	g_frames = static_cast<size_t>(RATE * block_ms / 1000);
	g_capacity = static_cast<size_t>(std::ceil(queue_ms / block_ms));
	g_items.clear();
	g_dropped = 0;
	g_dropped_before = 0;
	g_wake_pending = false;
	g_next = 0;
	// The device goes on into these while the main loop does not run.
	g_buffers.assign(std::max<size_t>(4, g_capacity), Buffer());
	MMRESULT started = MMSYSERR_NOERROR;
	for (Buffer &buffer : g_buffers) {
		buffer.samples.assign(g_frames, 0);
		buffer.header.lpData = reinterpret_cast<LPSTR>(buffer.samples.data());
		buffer.header.dwBufferLength = static_cast<DWORD>(g_frames * sizeof(int16_t));
		started = waveInPrepareHeader(g_device, &buffer.header, sizeof(WAVEHDR));
		if (started == MMSYSERR_NOERROR) {
			started = waveInAddBuffer(g_device, &buffer.header, sizeof(WAVEHDR));
		}
		if (started != MMSYSERR_NOERROR) {
			break;
		}
	}
	if (started == MMSYSERR_NOERROR) {
		started = waveInStart(g_device);
	}
	if (started != MMSYSERR_NOERROR) {
		close_device();
		return failure("start-failed", started);
	}
	g_last_data = GetTickCount64();
	SetTimer(service_window(), TIMER_MICROPHONE, 500, nullptr);
	g_session = ++g_last_session;
	WAVEINCAPSW caps{};
	UINT device = 0;
	waveInGetID(g_device, &device);
	g_name = waveInGetDevCapsW(device, &caps, sizeof(caps)) == MMSYSERR_NOERROR ? caps.szPname : L"";

	emit_deferred("microphone_capture_started", g_session, microphone_capture_state());
	Dictionary result = success();
	result["session"] = g_session;
	result["pending"] = true;
	result["queue_blocks"] = static_cast<int64_t>(g_capacity);
	return result;
}

bool microphone_capture_stop() {
	const bool running = g_session != 0;
	close_device();
	g_items.clear(); // no audio stays after a stop
	return running;
}

Dictionary microphone_capture_drain(int64_t session) {
	Dictionary result = success();
	Array items;
	if (session != 0 && session == g_last_session) {
		g_wake_pending = false;
		for (const Dictionary &item : g_items) {
			items.push_back(item);
		}
		g_items.clear();
	}
	result["items"] = items;
	result["dropped"] = g_dropped;
	result["session"] = session;
	result["running"] = session != 0 && session == g_session;
	return result;
}

Array microphone_devices() {
	Array result;
	winrt::com_ptr<IMMDeviceEnumerator> system;
	winrt::com_ptr<IMMDeviceCollection> devices;
	UINT count = 0;
	if (FAILED(CoCreateInstance(__uuidof(MMDeviceEnumerator), nullptr, CLSCTX_ALL, IID_PPV_ARGS(system.put()))) ||
			FAILED(system->EnumAudioEndpoints(eCapture, DEVICE_STATE_ACTIVE, devices.put())) || FAILED(devices->GetCount(&count))) {
		return result;
	}
	// WAVE_MAPPER, which the capture opens, takes this one.
	winrt::com_ptr<IMMDevice> standard;
	system->GetDefaultAudioEndpoint(eCapture, eConsole, standard.put());
	const std::wstring standard_id = id_of(standard);
	for (UINT i = 0; i < count; i++) {
		winrt::com_ptr<IMMDevice> device;
		if (FAILED(devices->Item(i, device.put()))) {
			continue;
		}
		const std::wstring id = id_of(device);
		Dictionary entry;
		entry["id"] = String(id.c_str()).sha256_text();
		entry["name"] = String(name_of(device).c_str());
		if (id == standard_id) {
			result.push_front(entry);
		} else {
			result.push_back(entry);
		}
	}
	return result;
}

Dictionary microphone_capture_state() {
	const bool running = g_session != 0;
	Dictionary result = success();
	result["running"] = running;
	result["starting"] = false;
	result["session"] = g_session;
	result["device"] = running ? String(g_name.c_str()) : String();
	result["sample_rate"] = running ? static_cast<double>(RATE) : 0.0;
	result["channels"] = running ? 1 : 0;
	result["block_frames"] = running ? static_cast<int64_t>(g_frames) : static_cast<int64_t>(0);
	result["dropped"] = g_dropped;
	return result;
}

} // namespace vgd
