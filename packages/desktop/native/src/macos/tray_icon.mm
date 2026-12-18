#include "tray_icon.h"

#include <algorithm>
#include <cmath>

namespace vgd_macos {

namespace {

constexpr double kRetina2xPixelThreshold = 36.0;
constexpr double kRectMatchTolerancePt = 6.0;

void collect_buttons(NSView *view, Class button_class, NSMutableArray<NSButton *> *out) {
	if (view == nil) {
		return;
	}
	if ([view isKindOfClass:button_class]) {
		[out addObject:(NSButton *)view];
	}
	for (NSView *subview in view.subviews) {
		collect_buttons(subview, button_class, out);
	}
}

double rect_center_distance(NSRect a, NSRect b) {
	const double dx = NSMidX(a) - NSMidX(b);
	const double dy = NSMidY(a) - NSMidY(b);
	return std::hypot(dx, dy);
}

void bitmap_pixel_size(NSImage *image, double &out_w, double &out_h) {
	out_w = 0.0;
	out_h = 0.0;
	for (NSImageRep *rep in image.representations) {
		if (rep.pixelsWide > 0 && rep.pixelsHigh > 0) {
			out_w = std::max(out_w, (double)rep.pixelsWide);
			out_h = std::max(out_h, (double)rep.pixelsHigh);
		}
	}
	if (out_w <= 0.0 || out_h <= 0.0) {
		out_w = image.size.width;
		out_h = image.size.height;
	}
}

NSButton *match_unique_rect(NSArray<NSButton *> *candidates, NSRect target, StatusButtonLookupStatus *out_status) {
	NSMutableArray<NSButton *> *matched = [NSMutableArray array];
	for (NSButton *button in candidates) {
		if (button.window == nil) {
			continue;
		}
		NSRect screen_rect = [button.window convertRectToScreen:button.frame];
		if (rect_center_distance(screen_rect, target) <= kRectMatchTolerancePt) {
			[matched addObject:button];
		}
	}
	if (matched.count == 1) {
		if (out_status != nullptr) {
			*out_status = StatusButtonLookupStatus::Found;
		}
		return matched[0];
	}
	if (out_status != nullptr) {
		*out_status = matched.count > 1 ? StatusButtonLookupStatus::Ambiguous : StatusButtonLookupStatus::NotFound;
	}
	return nil;
}

} // namespace

TrayIconPointSize tray_icon_point_size(double pixel_w, double pixel_h, double bar_thickness, double scale_hint) {
	if (!(pixel_w > 0.0 && pixel_h > 0.0) || !std::isfinite(pixel_w) || !std::isfinite(pixel_h)) {
		return { 0.0, 0.0 };
	}
	const double limit = (bar_thickness > 0.0 && std::isfinite(bar_thickness)) ? bar_thickness : 22.0;
	double w = pixel_w;
	double h = pixel_h;
	if (scale_hint >= 1.0 && std::isfinite(scale_hint)) {
		// Explicit scale requested by caller (including 1.0): divide by it, then clamp to bar.
		w /= scale_hint;
		h /= scale_hint;
	} else if (w >= kRetina2xPixelThreshold || h >= kRetina2xPixelThreshold) {
		// Auto mode: 36+ px bitmaps are treated as @2x Retina (36->18 pt, 44->22 pt).
		w /= 2.0;
		h /= 2.0;
	}
	if (w > limit || h > limit) {
		const double fit = std::min(limit / w, limit / h);
		w *= fit;
		h *= fit;
	}
	return { w, h };
}

NSRect godot_rect_to_cocoa_rect(
		double rx,
		double ry,
		double rw,
		double rh,
		double min_screen_x,
		double max_screen_y,
		double display_scale) {
	const double scale = (display_scale > 0.0 && std::isfinite(display_scale)) ? display_scale : 1.0;
	const double origin_x = min_screen_x * scale;
	const double origin_y = max_screen_y * scale;
	return NSMakeRect(
			(rx + origin_x) / scale,
			(origin_y - ry - rh) / scale,
			rw / scale,
			rh / scale);
}

NSButton *find_status_bar_button(
		NSArray<NSWindow *> *windows,
		const StatusButtonQuery &query,
		StatusButtonLookupStatus *out_status) {
	auto fail = [&](StatusButtonLookupStatus status) -> NSButton * {
		if (out_status != nullptr) {
			*out_status = status;
		}
		return nil;
	};
	if (windows == nil) {
		return fail(StatusButtonLookupStatus::NotFound);
	}
	Class target_class = query.match_any_button ? [NSButton class] : [NSStatusBarButton class];
	NSMutableArray<NSButton *> *candidates = [NSMutableArray array];
	for (NSWindow *window in windows) {
		collect_buttons(window.contentView, target_class, candidates);
	}
	if (candidates.count == 0) {
		return fail(StatusButtonLookupStatus::NotFound);
	}

	const bool has_valid_rect = query.has_cocoa_rect && query.cocoa_rect.size.width > 0.0 && query.cocoa_rect.size.height > 0.0;

	// 1. Exact tooltip match first (sentinel tooltips uniquely identify one status item
	// even before menu-bar layout when multiple new items share rect (0, 0, 22, 22)).
	if (query.has_tooltip && !query.tooltip.empty()) {
		NSString *wanted = [NSString stringWithUTF8String:query.tooltip.c_str()];
		NSMutableArray<NSButton *> *matched = [NSMutableArray array];
		for (NSButton *button in candidates) {
			if (button.toolTip != nil && [button.toolTip isEqualToString:wanted]) {
				[matched addObject:button];
			}
		}
		if (matched.count == 1) {
			if (out_status != nullptr) {
				*out_status = StatusButtonLookupStatus::Found;
			}
			return matched[0];
		}
		if (matched.count > 1 && has_valid_rect) {
			return match_unique_rect(matched, query.cocoa_rect, out_status);
		}
		return fail(matched.count > 1 ? StatusButtonLookupStatus::Ambiguous : StatusButtonLookupStatus::NotFound);
	}

	// 2. Rect match (only when unique — ties within tolerance are rejected as ambiguous).
	if (has_valid_rect) {
		return match_unique_rect(candidates, query.cocoa_rect, out_status);
	}

	// 3. Unconstrained call: succeed only when there is a single status item in this app.
	if (candidates.count == 1) {
		if (out_status != nullptr) {
			*out_status = StatusButtonLookupStatus::Found;
		}
		return candidates[0];
	}
	return fail(StatusButtonLookupStatus::Ambiguous);
}

bool apply_status_button_template(
		NSButton *button,
		bool is_template,
		double bar_thickness,
		double scale_hint,
		TrayIconPointSize *out_size) {
	if (button == nil || button.image == nil) {
		return false;
	}
	// Copy before mutating so NSButtonCell does not short-circuit -setImage: on pointer
	// equality and retain cached monochrome template appearance after true -> false.
	NSImage *updated = [button.image copy];
	if (updated == nil) {
		return false;
	}
	double px_w = 0.0;
	double px_h = 0.0;
	bitmap_pixel_size(updated, px_w, px_h);
	if (is_template) {
		const TrayIconPointSize pt = tray_icon_point_size(px_w, px_h, bar_thickness, scale_hint);
		if (pt.width > 0.0 && pt.height > 0.0) {
			updated.size = NSMakeSize(pt.width, pt.height);
		}
		[updated setTemplate:YES];
		// Scale down only so 18x18 pt icons are not stretched up to 22x22 pt while 22x22 pt fills cleanly.
		button.imageScaling = NSImageScaleProportionallyDown;
		if (out_size != nullptr) {
			*out_size = pt;
		}
	} else {
		// Restore Godot's original non-template full-color size and scaling.
		if (px_w > 0.0 && px_h > 0.0) {
			updated.size = NSMakeSize(px_w, px_h);
		}
		[updated setTemplate:NO];
		button.imageScaling = NSImageScaleProportionallyUpOrDown;
		if (out_size != nullptr) {
			*out_size = { updated.size.width, updated.size.height };
		}
	}
	button.image = updated;
	[button setNeedsDisplay:YES];
	return true;
}

} // namespace vgd_macos
