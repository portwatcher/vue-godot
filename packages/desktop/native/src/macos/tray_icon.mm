#include "tray_icon.h"

#include <algorithm>
#include <cmath>

namespace vgd_macos {

namespace {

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

} // namespace

TrayIconPointSize tray_icon_point_size(double pixel_w, double pixel_h, double bar_thickness, double scale_hint) {
	if (!(pixel_w > 0.0 && pixel_h > 0.0) || !std::isfinite(pixel_w) || !std::isfinite(pixel_h)) {
		return { 0.0, 0.0 };
	}
	const double limit = (bar_thickness > 0.0 && std::isfinite(bar_thickness)) ? bar_thickness : 22.0;
	double w = pixel_w;
	double h = pixel_h;
	if (w > limit || h > limit) {
		const double divisor = (scale_hint > 1.0 && std::isfinite(scale_hint)) ? scale_hint : 2.0;
		w /= divisor;
		h /= divisor;
		if (w > limit || h > limit) {
			const double fit = std::min(limit / w, limit / h);
			w *= fit;
			h *= fit;
		}
	}
	return { w, h };
}

NSButton *find_status_bar_button(NSArray<NSWindow *> *windows, const StatusButtonQuery &query) {
	if (windows == nil) {
		return nil;
	}
	Class target_class = query.match_any_button ? [NSButton class] : [NSStatusBarButton class];
	NSMutableArray<NSButton *> *candidates = [NSMutableArray array];
	for (NSWindow *window in windows) {
		collect_buttons(window.contentView, target_class, candidates);
	}
	if (candidates.count == 0) {
		return nil;
	}

	// 1. Prefer exact screen-rect match when caller supplied a non-empty rect.
	if (query.has_cocoa_rect && query.cocoa_rect.size.width > 0.0 && query.cocoa_rect.size.height > 0.0) {
		NSButton *best = nil;
		double best_dist = 1e9;
		for (NSButton *button in candidates) {
			if (button.window == nil) {
				continue;
			}
			NSRect screen_rect = [button.window convertRectToScreen:button.frame];
			const double dist = rect_center_distance(screen_rect, query.cocoa_rect);
			if (dist <= 6.0 && dist < best_dist) {
				best_dist = dist;
				best = button;
			}
		}
		if (best != nil) {
			return best;
		}
	}

	// 2. Match by tooltip when non-empty.
	if (query.has_tooltip && !query.tooltip.empty()) {
		NSString *wanted = [NSString stringWithUTF8String:query.tooltip.c_str()];
		NSMutableArray<NSButton *> *matched = [NSMutableArray array];
		for (NSButton *button in candidates) {
			if (button.toolTip != nil && [button.toolTip isEqualToString:wanted]) {
				[matched addObject:button];
			}
		}
		if (matched.count == 1) {
			return matched[0];
		}
		if (matched.count > 1) {
			return matched.lastObject;
		}
	}

	// 3. Single status item in this app: unambiguous fallback.
	if (candidates.count == 1) {
		return candidates[0];
	}
	return nil;
}

bool apply_status_button_template(NSButton *button, bool is_template, double bar_thickness, double scale_hint, TrayIconPointSize *out_size) {
	if (button == nil || button.image == nil) {
		return false;
	}
	NSImage *image = button.image;
	double px_w = 0.0;
	double px_h = 0.0;
	bitmap_pixel_size(image, px_w, px_h);
	const TrayIconPointSize pt = tray_icon_point_size(px_w, px_h, bar_thickness, scale_hint);
	if (pt.width > 0.0 && pt.height > 0.0) {
		image.size = NSMakeSize(pt.width, pt.height);
	}
	[image setTemplate:(is_template ? YES : NO)];
	// Scale down only so 18x18 pt icons are not stretched up to 22x22 pt while 22x22 pt fills cleanly.
	button.imageScaling = NSImageScaleProportionallyDown;
	button.image = image;
	[button setNeedsDisplay:YES];
	if (out_size != nullptr) {
		*out_size = pt;
	}
	return true;
}

} // namespace vgd_macos
