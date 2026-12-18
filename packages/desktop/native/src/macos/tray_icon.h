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

enum class StatusButtonLookupStatus {
	Found,
	NotFound,
	Ambiguous,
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
// - Explicit `scale_hint >= 1.0` divides pixel dimensions by `scale_hint` and clamps to `bar_thickness`.
// - Auto (`scale_hint <= 0.0`): bitmaps <= `bar_thickness` keep pixel size in points; bitmaps
//   >= 36 px on either axis are treated as @2x Retina (divided by 2 and clamped to `bar_thickness`);
//   intermediate bitmaps (23..35 px) clamp proportionally to `bar_thickness` without halving.
TrayIconPointSize tray_icon_point_size(double pixel_w, double pixel_h, double bar_thickness, double scale_hint = 0.0);

// Convert a Godot DisplayServer rect (top-left origin, scaled by Godot's
// DisplayServer.screen_get_max_scale(), which is 1.0 when allow_hidpi is false)
// into a Cocoa screen-space NSRect (bottom-left origin, points).
NSRect godot_rect_to_cocoa_rect(
		double rx,
		double ry,
		double rw,
		double rh,
		double min_screen_x,
		double max_screen_y,
		double display_scale);

// Locate the single exact status-bar button matching `query` inside `windows`.
// Returns nil and sets `out_status` to Ambiguous or NotFound when no single unique match exists.
NSButton *find_status_bar_button(
		NSArray<NSWindow *> *windows,
		const StatusButtonQuery &query,
		StatusButtonLookupStatus *out_status = nullptr);

// Copy `button.image`, set `isTemplate` and size/scaling (restoring Godot's default
// non-template look when `is_template` is false), and reassign the copy so AppKit
// invalidates its cached button-cell rendering.
bool apply_status_button_template(
		NSButton *button,
		bool is_template,
		double bar_thickness,
		double scale_hint = 0.0,
		TrayIconPointSize *out_size = nullptr);

} // namespace vgd_macos
