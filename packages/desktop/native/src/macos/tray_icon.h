// macOS status-item template image and Retina point-size helpers.
// Keeps pure AppKit logic testable without showing any window or status item.
#pragma once

#import <AppKit/AppKit.h>

#include <string>

namespace vgd_macos {

struct TrayIconPointSize {
	double width = 0.0;
	double height = 0.0;
};

struct StatusButtonQuery {
	bool has_cocoa_rect = false;
	NSRect cocoa_rect = NSZeroRect;
	bool has_tooltip = false;
	std::string tooltip;
	// Production matches NSStatusBarButton; off-screen unit checks may match any NSButton.
	bool match_any_button = false;
};

// Logical point size for a macOS status-bar NSImage from its bitmap pixels.
// - 1x bitmaps (<= bar_thickness, e.g. 18x18 or 22x22) keep their pixel size in points.
// - 2x Retina bitmaps (> bar_thickness, e.g. 36x36 or 44x44) divide by scale_hint (default 2)
//   and clamp proportionally to bar_thickness if still larger.
TrayIconPointSize tray_icon_point_size(double pixel_w, double pixel_h, double bar_thickness, double scale_hint = 2.0);

// Locate the status-bar button matching `query` inside `windows`.
NSButton *find_status_bar_button(NSArray<NSWindow *> *windows, const StatusButtonQuery &query);

// Mark `button.image` as a macOS template image (or non-template) and apply
// the logical point size while preserving the 2x NSBitmapImageRep pixels.
bool apply_status_button_template(NSButton *button, bool is_template, double bar_thickness, double scale_hint, TrayIconPointSize *out_size = nullptr);

} // namespace vgd_macos
