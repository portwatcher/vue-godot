// The mouse area of a window. Godot's own area (SetWindowRgn) also cuts the
// picture: what is outside it does not show and its edge is jagged. Here the
// window always shows completely; a timer looks at the mouse and lets the
// window below take the input outside the area.
#include "support.h"

#include "../desktop_platform.h"

#include <commctrl.h>

#include <map>
#include <memory>
#include <utility>
#include <vector>

namespace vgd_windows {

namespace {

class ClickRegion {
	static constexpr UINT_PTR ID = 0x5647; // of the subclass and its timer
	static constexpr UINT INTERVAL_MS = 16;
	HWND window;
	std::vector<POINT> polygon;
	bool through = true;
	bool attached = false;

	bool contains(POINT point) const {
		bool inside = false;
		for (size_t i = 0, j = polygon.size() - 1; i < polygon.size(); j = i++) {
			const POINT a = polygon[i], b = polygon[j];
			if ((a.y > point.y) != (b.y > point.y) &&
					point.x < static_cast<double>(b.x - a.x) * (point.y - a.y) / (b.y - a.y) + a.x) {
				inside = !inside;
			}
		}
		return inside;
	}

	LONG_PTR styled(LONG_PTR style) const {
		style |= WS_EX_LAYERED;
		return through ? style | WS_EX_TRANSPARENT : style & ~static_cast<LONG_PTR>(WS_EX_TRANSPARENT);
	}

	void restyle() const {
		// The subclass adds the bits (WM_STYLECHANGING), also to Godot's changes.
		SetWindowLongPtrW(window, GWL_EXSTYLE, styled(GetWindowLongPtrW(window, GWL_EXSTYLE)));
	}

	void update() {
		// A press keeps its window until the release (drag, text selection).
		for (const int button : { VK_LBUTTON, VK_RBUTTON, VK_MBUTTON }) {
			if (GetAsyncKeyState(button) & 0x8000) {
				return;
			}
		}
		POINT point{};
		if (!GetCursorPos(&point) || !ScreenToClient(window, &point)) {
			return;
		}
		const bool next = !contains(point);
		if (next != through) {
			through = next;
			restyle();
		}
	}

	static LRESULT CALLBACK dispatch(HWND window, UINT message, WPARAM wparam, LPARAM lparam, UINT_PTR, DWORD_PTR data);

public:
	explicit ClickRegion(HWND target) : window(target) {}

	bool attach() {
		attached = SetWindowSubclass(window, dispatch, ID, reinterpret_cast<DWORD_PTR>(this)) != FALSE;
		if (attached) {
			restyle();
			SetLayeredWindowAttributes(window, 0, 255, LWA_ALPHA);
			SetTimer(window, ID, INTERVAL_MS, nullptr);
		}
		return attached;
	}

	/** `restore`: the window lives on and takes all input again. */
	void detach(bool restore) {
		if (!attached) {
			return;
		}
		attached = false;
		KillTimer(window, ID);
		RemoveWindowSubclass(window, dispatch, ID);
		if (restore) {
			SetWindowLongPtrW(window, GWL_EXSTYLE,
					GetWindowLongPtrW(window, GWL_EXSTYLE) & ~static_cast<LONG_PTR>(WS_EX_TRANSPARENT));
		}
	}

	void set(std::vector<POINT> points) {
		polygon = std::move(points);
		update();
	}
};

std::map<HWND, std::unique_ptr<ClickRegion>> g_regions;

LRESULT CALLBACK ClickRegion::dispatch(HWND window, UINT message, WPARAM wparam, LPARAM lparam, UINT_PTR, DWORD_PTR data) {
	auto *self = reinterpret_cast<ClickRegion *>(data);
	if (message == WM_TIMER && wparam == ID) {
		self->update();
		return 0;
	}
	if (message == WM_STYLECHANGING) {
		auto *style = reinterpret_cast<STYLESTRUCT *>(lparam);
		if (static_cast<int>(wparam) == GWL_EXSTYLE) {
			style->styleNew = static_cast<DWORD>(self->styled(style->styleNew));
		} else if (static_cast<int>(wparam) == GWL_STYLE) {
			// Godot drops WS_VISIBLE when it changes the focus flag of a
			// window that takes no focus: the window disappeared at a click on
			// its text field. A real hide does not come this way.
			style->styleNew |= style->styleOld & WS_VISIBLE;
		}
	}
	if (message == WM_NCDESTROY) {
		self->detach(false);
		g_regions.erase(window); // deletes self
	}
	return DefSubclassProc(window, message, wparam, lparam);
}

} // namespace

void click_region_shutdown() {
	for (auto &entry : g_regions) {
		entry.second->detach(true);
	}
	g_regions.clear();
}

} // namespace vgd_windows

using namespace vgd_windows;

namespace vgd {

bool set_window_click_region(int64_t handle, bool enabled, const godot::PackedVector2Array &points) {
	HWND window = own_window(handle);
	if (window == nullptr) {
		return false;
	}
	auto found = g_regions.find(window);
	if (!enabled) {
		if (found != g_regions.end()) {
			found->second->detach(true);
			g_regions.erase(found);
		}
		return true;
	}
	if (found == g_regions.end()) {
		auto region = std::make_unique<ClickRegion>(window);
		if (!region->attach()) {
			return false;
		}
		found = g_regions.emplace(window, std::move(region)).first;
	}
	std::vector<POINT> polygon;
	polygon.reserve(points.size());
	for (int64_t i = 0; i < points.size(); i++) {
		polygon.push_back({ static_cast<LONG>(points[i].x), static_cast<LONG>(points[i].y) });
	}
	found->second->set(std::move(polygon));
	return true;
}

} // namespace vgd
