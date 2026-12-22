// Screen capture with Windows.Graphics.Capture. The user selects a window or
// a display in the system's picker; there is no other permission. One capture
// session per picture: opened, one frame read, closed. A timer of the service
// window looks for the frame, so no capture thread calls into Godot.
#include "support.h"

#include "../desktop_platform.h"
#include "picture.h"

#include <d3d11.h>
#include <roapi.h>
#include <shobjidl_core.h>
#include <windows.graphics.directx.direct3d11.interop.h>
#include <winrt/Windows.Foundation.h>
#include <winrt/Windows.Graphics.Capture.h>
#include <winrt/Windows.Graphics.DirectX.Direct3D11.h>

#include <godot_cpp/classes/image.hpp>
#include <godot_cpp/variant/array.hpp>
#include <godot_cpp/variant/packed_byte_array.hpp>

#include <algorithm>
#include <atomic>
#include <memory>
#include <utility>
#include <vector>

namespace vgd_windows {

namespace {

using namespace winrt;
using namespace winrt::Windows::Foundation;
using namespace winrt::Windows::Graphics::Capture;
using namespace winrt::Windows::Graphics::DirectX;
using namespace winrt::Windows::Graphics::DirectX::Direct3D11;
using ::Windows::Graphics::DirectX::Direct3D11::IDirect3DDxgiInterfaceAccess;

constexpr UINT POLL_INTERVAL_MS = 15;
constexpr ULONGLONG FRAME_TIMEOUT_MS = 3000;

struct Request {
	int64_t id = 0; // 0: none
	int max_width = 640;
	int max_height = 360;
	int columns = 16;
	int rows = 9;
	godot::String format;
	double quality = 0.7;
	double skip_below = -1;
	std::vector<uint8_t> previous;
	ULONGLONG started = 0;
};

struct Capture {
	bool initialized = false;
	IAsyncOperation<GraphicsCaptureItem> picking{ nullptr };
	GraphicsCaptureItem item{ nullptr };
	// The item reports its end from another thread.
	std::shared_ptr<std::atomic_bool> closed;
	GraphicsCaptureItem::Closed_revoker on_closed;
	com_ptr<ID3D11Device> gpu;
	com_ptr<ID3D11DeviceContext> context;
	IDirect3DDevice device{ nullptr };
	Direct3D11CaptureFramePool pool{ nullptr };
	GraphicsCaptureSession session{ nullptr };
	std::vector<std::pair<HWND, DWORD>> excluded;
	Request request;
};

std::unique_ptr<Capture> g_capture;
int64_t g_next_request = 1;
int64_t g_selection = 0; // reported as the display: grids of two selections are not compared

bool is_supported() {
	static const bool supported = [] {
		try {
			return GraphicsCaptureSession::IsSupported();
		} catch (...) {
			return false;
		}
	}();
	return supported;
}

struct OwnWindows {
	std::vector<std::pair<HWND, DWORD>> *excluded;
	bool ok = true;
};

BOOL CALLBACK exclude_window(HWND window, LPARAM data) {
	auto *own = reinterpret_cast<OwnWindows *>(data);
	DWORD process = 0;
	GetWindowThreadProcessId(window, &process);
	if (process != GetCurrentProcessId() || !IsWindowVisible(window)) {
		return TRUE;
	}
	DWORD affinity = WDA_NONE;
	own->ok = GetWindowDisplayAffinity(window, &affinity) && SetWindowDisplayAffinity(window, WDA_EXCLUDEFROMCAPTURE);
	if (own->ok) {
		own->excluded->push_back({ window, affinity });
	}
	return own->ok;
}

/** False when a window of the app would show in the picture. */
bool exclude_own_windows(Capture &capture) {
	OwnWindows own{ &capture.excluded };
	EnumWindows(exclude_window, reinterpret_cast<LPARAM>(&own));
	return own.ok;
}

void end_session(Capture &capture) {
	KillTimer(service_window(), TIMER_CAPTURE);
	if (capture.session) {
		try {
			capture.session.Close();
		} catch (...) {
		}
		capture.session = nullptr;
	}
	if (capture.pool) {
		try {
			capture.pool.Close();
		} catch (...) {
		}
		capture.pool = nullptr;
	}
	for (const auto &entry : capture.excluded) {
		SetWindowDisplayAffinity(entry.first, entry.second);
	}
	capture.excluded.clear();
}

void finish(Capture &capture, const godot::Dictionary &result) {
	end_session(capture);
	const int64_t id = capture.request.id;
	capture.request = Request();
	if (id != 0) {
		emit_deferred("screen_capture_result", id, result);
	}
}

void release_selection() {
	if (!g_capture) {
		return;
	}
	finish(*g_capture, failure("not-granted"));
	if (g_capture->picking) {
		try {
			g_capture->picking.Cancel();
		} catch (...) {
		}
	}
	g_capture->on_closed.revoke();
	const bool initialized = g_capture->initialized;
	g_capture.reset();
	if (initialized) {
		RoUninitialize();
	}
}

enum class Selection { None, Selecting, Granted };

Selection selection() {
	if (!g_capture) {
		return Selection::None;
	}
	Capture &capture = *g_capture;
	try {
		if (capture.picking) {
			if (capture.picking.Status() == AsyncStatus::Started) {
				return Selection::Selecting;
			}
			capture.item = capture.picking.GetResults();
			capture.picking = nullptr;
			if (capture.item) {
				capture.on_closed = capture.item.Closed(auto_revoke,
						[closed = capture.closed](auto &&, auto &&) { closed->store(true); });
			}
		}
		if (capture.item && !capture.closed->load()) {
			return Selection::Granted;
		}
	} catch (...) {
		// Cancelled, or the selected window is gone.
	}
	release_selection();
	return Selection::None;
}

void ensure_gpu(Capture &capture) {
	if (capture.device) {
		return;
	}
	capture.gpu = nullptr;
	capture.context = nullptr;
	check_hresult(D3D11CreateDevice(nullptr, D3D_DRIVER_TYPE_HARDWARE, nullptr, D3D11_CREATE_DEVICE_BGRA_SUPPORT, nullptr, 0,
			D3D11_SDK_VERSION, capture.gpu.put(), nullptr, capture.context.put()));
	com_ptr<::IInspectable> wrapped;
	check_hresult(CreateDirect3D11DeviceFromDXGIDevice(capture.gpu.as<IDXGIDevice>().get(), wrapped.put()));
	capture.device = wrapped.as<IDirect3DDevice>();
}

/** The reduced RGB8 picture; empty when the frame does not fit its texture (the window grew). */
godot::PackedByteArray read_frame(Capture &capture, const Direct3D11CaptureFrame &frame, PictureSize &size) {
	com_ptr<ID3D11Texture2D> source;
	check_hresult(frame.Surface().as<IDirect3DDxgiInterfaceAccess>()->GetInterface(__uuidof(ID3D11Texture2D), source.put_void()));
	D3D11_TEXTURE2D_DESC desc{};
	source->GetDesc(&desc);
	const auto content = frame.ContentSize();
	godot::PackedByteArray rgb;
	if (content.Width <= 0 || content.Height <= 0 || content.Width > static_cast<int>(desc.Width) ||
			content.Height > static_cast<int>(desc.Height)) {
		return rgb;
	}
	desc.Usage = D3D11_USAGE_STAGING;
	desc.BindFlags = 0;
	desc.CPUAccessFlags = D3D11_CPU_ACCESS_READ;
	desc.MiscFlags = 0;
	com_ptr<ID3D11Texture2D> pixels;
	check_hresult(capture.gpu->CreateTexture2D(&desc, nullptr, pixels.put()));
	capture.context->CopyResource(pixels.get(), source.get());

	size = picture_fit(content.Width, content.Height, capture.request.max_width, capture.request.max_height);
	rgb.resize(static_cast<int64_t>(size.width) * size.height * 3);
	D3D11_MAPPED_SUBRESOURCE input{};
	check_hresult(capture.context->Map(pixels.get(), 0, D3D11_MAP_READ, 0, &input));
	reduce_bgra(static_cast<const uint8_t *>(input.pData), input.RowPitch, content.Width, content.Height, size, rgb.ptrw());
	capture.context->Unmap(pixels.get(), 0);
	return rgb;
}

godot::Dictionary picture_result(const Request &request, const godot::PackedByteArray &rgb, PictureSize size, ULONGLONG captured) {
	const std::vector<uint8_t> grid = picture_grid(rgb.ptr(), size, request.columns, request.rows);
	const double change = picture_change(request.previous, grid);
	const bool skipped = request.skip_below >= 0 && change >= 0 && change < request.skip_below;
	godot::PackedByteArray data;
	if (!skipped && request.format != "none") {
		const auto image = godot::Image::create_from_data(size.width, size.height, false, godot::Image::FORMAT_RGB8, rgb);
		data = request.format == "png" ? image->save_png_to_buffer()
									   : image->save_jpg_to_buffer(static_cast<float>(request.quality));
		if (data.is_empty()) {
			return failure("capture-failed");
		}
	}
	godot::PackedByteArray luma;
	luma.resize(static_cast<int64_t>(grid.size()));
	std::copy(grid.begin(), grid.end(), luma.ptrw());

	const ULONGLONG now = GetTickCount64();
	godot::Dictionary result = success();
	result["width"] = size.width;
	result["height"] = size.height;
	result["format"] = request.format;
	result["data"] = data;
	result["luma"] = luma;
	result["columns"] = request.columns;
	result["rows"] = request.rows;
	result["change"] = change;
	result["skipped"] = skipped;
	result["display"] = g_selection;
	result["capture_ms"] = static_cast<int64_t>(captured - request.started);
	result["process_ms"] = static_cast<int64_t>(now - captured);
	result["total_ms"] = static_cast<int64_t>(now - request.started);
	return result;
}

void poll_frame(Capture &capture) {
	if (screen_away()) {
		finish(capture, failure("screen-unavailable"));
		return;
	}
	if (selection() != Selection::Granted) {
		return; // released: the request got its answer there
	}
	try {
		if (auto frame = capture.pool.TryGetNextFrame()) {
			PictureSize size{};
			const auto content = frame.ContentSize();
			const godot::PackedByteArray rgb = read_frame(capture, frame, size);
			frame.Close();
			if (!rgb.is_empty()) {
				const ULONGLONG captured = GetTickCount64();
				// The app's windows show in other captures again before the encoding.
				end_session(capture);
				finish(capture, picture_result(capture.request, rgb, size, captured));
				return;
			}
			if (content.Width > 0 && content.Height > 0) {
				capture.pool.Recreate(capture.device, DirectXPixelFormat::B8G8R8A8UIntNormalized, 1, content);
			}
		}
	} catch (const hresult_error &error) {
		capture.device = nullptr; // a new GPU device next time
		finish(capture, failure("capture-failed", error.code()));
		return;
	} catch (...) {
		capture.device = nullptr;
		finish(capture, failure("capture-failed"));
		return;
	}
	// A minimized window gives no frame.
	if (GetTickCount64() - capture.request.started > FRAME_TIMEOUT_MS) {
		finish(capture, failure("capture-failed"));
	}
}

std::vector<uint8_t> bytes_of(const godot::Variant &value) {
	std::vector<uint8_t> bytes;
	const godot::Array values = value;
	for (int64_t i = 0; i < values.size(); i++) {
		bytes.push_back(static_cast<uint8_t>(int64_t(values[i])));
	}
	return bytes;
}

int clamped(const godot::Dictionary &options, const char *name, int64_t fallback, int64_t maximum) {
	return static_cast<int>(std::clamp<int64_t>(int64_t(options.get(name, fallback)), 1, maximum));
}

} // namespace

bool screen_capture_message(UINT message, WPARAM wparam) {
	if (message != WM_TIMER || wparam != TIMER_CAPTURE) {
		return false;
	}
	if (g_capture && g_capture->pool) {
		poll_frame(*g_capture);
	} else {
		KillTimer(service_window(), TIMER_CAPTURE);
	}
	return true;
}

void screen_capture_shutdown() { release_selection(); }

} // namespace vgd_windows

using namespace vgd_windows;

namespace vgd {

godot::Dictionary screen_capture_status() {
	const Selection current = selection();
	godot::Dictionary result = success();
	result["supported"] = is_supported();
	result["granted"] = current == Selection::Granted;
	result["selecting"] = current == Selection::Selecting;
	result["requested"] = false;
	return result;
}

// Only the picker grants, and it needs a window: screen_capture_pick().
godot::Dictionary screen_capture_request() { return screen_capture_status(); }

bool screen_capture_pick(int64_t owner) {
	release_selection();
	HWND window = own_window(owner);
	if (window == nullptr || !is_supported()) {
		return false;
	}
	const HRESULT apartment = RoInitialize(RO_INIT_SINGLETHREADED);
	if (FAILED(apartment) && apartment != RPC_E_CHANGED_MODE) {
		return false;
	}
	g_capture = std::make_unique<Capture>();
	g_capture->initialized = SUCCEEDED(apartment);
	g_capture->closed = std::make_shared<std::atomic_bool>(false);
	g_selection++;
	try {
		GraphicsCapturePicker picker;
		check_hresult(picker.as<IInitializeWithWindow>()->Initialize(window));
		g_capture->picking = picker.PickSingleItemAsync();
		return true;
	} catch (...) {
		release_selection();
		return false;
	}
}

int64_t screen_capture_async(const godot::Dictionary &options) {
	const int64_t id = g_next_request++;
	const auto refuse = [id](const godot::Dictionary &result) {
		emit_deferred("screen_capture_result", id, result);
		return id;
	};
	if (screen_away()) {
		return refuse(failure("screen-unavailable"));
	}
	if (selection() != Selection::Granted) {
		return refuse(failure("not-granted"));
	}
	Capture &capture = *g_capture;
	if (capture.request.id != 0) {
		return refuse(failure("busy"));
	}
	Request request;
	request.id = id;
	request.max_width = clamped(options, "max_width", 640, 16384);
	request.max_height = clamped(options, "max_height", 360, 16384);
	request.columns = clamped(options, "columns", 16, 64);
	request.rows = clamped(options, "rows", 9, 64);
	request.format = options.get("format", "jpeg");
	request.quality = std::clamp(double(options.get("quality", 0.7)), 0.0, 1.0);
	request.skip_below = double(options.get("skip_below", -1.0));
	const int64_t previous_display = int64_t(options.get("previous_display", 0));
	if (previous_display == 0 || previous_display == g_selection) {
		request.previous = bytes_of(options.get("previous", godot::Array()));
	}
	request.started = GetTickCount64();
	capture.request = request;
	try {
		if (!bool(options.get("include_own_windows", false)) && !exclude_own_windows(capture)) {
			finish(capture, failure("own-windows"));
			return id;
		}
		ensure_gpu(capture);
		capture.pool = Direct3D11CaptureFramePool::CreateFreeThreaded(capture.device,
				DirectXPixelFormat::B8G8R8A8UIntNormalized, 1, capture.item.Size());
		capture.session = capture.pool.CreateCaptureSession(capture.item);
		capture.session.IsCursorCaptureEnabled(false);
		capture.session.StartCapture();
		SetTimer(service_window(), TIMER_CAPTURE, POLL_INTERVAL_MS, nullptr);
	} catch (const hresult_error &error) {
		capture.device = nullptr;
		finish(capture, failure("capture-failed", error.code()));
	} catch (...) {
		finish(capture, failure("capture-failed"));
	}
	return id;
}

void screen_capture_release() { release_selection(); }

} // namespace vgd
