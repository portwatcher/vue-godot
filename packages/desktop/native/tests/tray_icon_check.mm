// Checks native/src/macos/tray_icon.mm on real AppKit without ordering any
// window or status item on screen (NSApplicationActivationPolicyProhibited).
// Verifies auto/explicit point sizing (including 23..35 px and scale_hint=1),
// unique-match/ambiguous/not-found button lookup (including same-rect pre-layout
// buttons and duplicate tooltips), NSImage copying, scaling restoration, and
// real off-screen rendered pixels across template true -> false transitions.
// Prints TRAY_ICON {json}.
#import <AppKit/AppKit.h>

#include <cmath>
#include <cstdio>
#include <string>

#include "../src/macos/tray_icon.h"

namespace {

NSImage *make_solid_bitmap_image(NSInteger pixels_w, NSInteger pixels_h, uint8_t r, uint8_t g, uint8_t b, uint8_t a) {
	NSBitmapImageRep *rep = [[NSBitmapImageRep alloc]
			initWithBitmapDataPlanes:nullptr
						  pixelsWide:pixels_w
						  pixelsHigh:pixels_h
					   bitsPerSample:8
					 samplesPerPixel:4
							hasAlpha:YES
							isPlanar:NO
					  colorSpaceName:NSDeviceRGBColorSpace
						 bytesPerRow:pixels_w * 4
						bitsPerPixel:32];
	uint8_t *data = [rep bitmapData];
	const NSInteger count = pixels_w * pixels_h;
	for (NSInteger i = 0; i < count; ++i) {
		data[i * 4 + 0] = r;
		data[i * 4 + 1] = g;
		data[i * 4 + 2] = b;
		data[i * 4 + 3] = a;
	}
	NSImage *img = [[NSImage alloc] initWithSize:NSMakeSize(pixels_w, pixels_h)];
	[img addRepresentation:rep];
	return img;
}

struct SampledRGBA {
	double r = 0.0;
	double g = 0.0;
	double b = 0.0;
	double a = 0.0;
};

SampledRGBA render_button_center_pixel(NSButton *button) {
	NSBitmapImageRep *rep = [button bitmapImageRepForCachingDisplayInRect:button.bounds];
	if (rep == nil) {
		return {};
	}
	[button cacheDisplayInRect:button.bounds toBitmapImageRep:rep];
	const NSInteger cx = rep.pixelsWide / 2;
	const NSInteger cy = rep.pixelsHigh / 2;
	NSColor *raw = [rep colorAtX:cx y:cy];
	NSColor *srgb = [raw colorUsingColorSpace:[NSColorSpace sRGBColorSpace]];
	if (srgb == nil) {
		return {};
	}
	return {
		srgb.redComponent * 255.0,
		srgb.greenComponent * 255.0,
		srgb.blueComponent * 255.0,
		srgb.alphaComponent * 255.0,
	};
}

bool is_vivid_red(const SampledRGBA &px) {
	return px.a > 200.0 && px.r > 180.0 && (px.r - px.g) > 120.0 && (px.r - px.b) > 120.0;
}

bool pixels_match(const SampledRGBA &a, const SampledRGBA &b) {
	return std::fabs(a.r - b.r) <= 2.0 &&
			std::fabs(a.g - b.g) <= 2.0 &&
			std::fabs(a.b - b.b) <= 2.0 &&
			std::fabs(a.a - b.a) <= 2.0;
}

bool is_monochrome(const SampledRGBA &px) {
	return px.a > 120.0 && std::fabs(px.r - px.g) <= 12.0 && std::fabs(px.r - px.b) <= 12.0;
}

bool near(double a, double b) {
	return std::fabs(a - b) < 0.01;
}

} // namespace

int main() {
	@autoreleasepool {
		[NSApplication sharedApplication];
		[NSApp setActivationPolicy:NSApplicationActivationPolicyProhibited];

		// 1. Point size math: auto mode (scale_hint=0), explicit 1x, explicit 2x, 23..35 px clamp, non-square.
		auto p18 = vgd_macos::tray_icon_point_size(18, 18, 22);
		auto p22 = vgd_macos::tray_icon_point_size(22, 22, 22);
		auto p23 = vgd_macos::tray_icon_point_size(23, 23, 22);
		auto p24 = vgd_macos::tray_icon_point_size(24, 24, 22);
		auto p32 = vgd_macos::tray_icon_point_size(32, 32, 22);
		auto p35 = vgd_macos::tray_icon_point_size(35, 35, 22);
		auto p36 = vgd_macos::tray_icon_point_size(36, 36, 22);
		auto p44 = vgd_macos::tray_icon_point_size(44, 44, 22);
		auto p88 = vgd_macos::tray_icon_point_size(88, 88, 22);
		auto pRect = vgd_macos::tray_icon_point_size(32, 40, 22);
		auto pMidRect = vgd_macos::tray_icon_point_size(24, 30, 22);
		auto pScale1_24 = vgd_macos::tray_icon_point_size(24, 24, 22, 1.0);
		auto pScale1_36 = vgd_macos::tray_icon_point_size(36, 36, 22, 1.0);
		auto pScale1_18 = vgd_macos::tray_icon_point_size(18, 18, 22, 1.0);
		auto pScale2_36 = vgd_macos::tray_icon_point_size(36, 36, 22, 2.0);
		const bool math_ok = near(p18.width, 18) && near(p18.height, 18) &&
				near(p22.width, 22) && near(p22.height, 22) &&
				near(p23.width, 22) && near(p23.height, 22) &&
				near(p24.width, 22) && near(p24.height, 22) &&
				near(p32.width, 22) && near(p32.height, 22) &&
				near(p35.width, 22) && near(p35.height, 22) &&
				near(p36.width, 18) && near(p36.height, 18) &&
				near(p44.width, 22) && near(p44.height, 22) &&
				near(p88.width, 22) && near(p88.height, 22) &&
				near(pRect.width, 16) && near(pRect.height, 20) &&
				near(pMidRect.width, 17.6) && near(pMidRect.height, 22) &&
				near(pScale1_24.width, 22) && near(pScale1_24.height, 22) &&
				near(pScale1_36.width, 22) && near(pScale1_36.height, 22) &&
				near(pScale1_18.width, 18) && near(pScale1_18.height, 18) &&
				near(pScale2_36.width, 18) && near(pScale2_36.height, 18);

		// 2. Lookup: unique match or error (Ambiguous / NotFound), never mutates the wrong button.
		// Simulate two status items created in the same tick sharing pre-layout rect (0, 0, 22, 22).
		NSWindow *sameRectWin1 = [[NSWindow alloc] initWithContentRect:NSMakeRect(0, 0, 22, 22)
															 styleMask:NSWindowStyleMaskBorderless
															   backing:NSBackingStoreBuffered
																 defer:NO];
		NSButton *sameBtn1 = [[NSButton alloc] initWithFrame:NSMakeRect(0, 0, 22, 22)];
		sameBtn1.toolTip = @"First";
		[sameRectWin1.contentView addSubview:sameBtn1];

		NSWindow *sameRectWin2 = [[NSWindow alloc] initWithContentRect:NSMakeRect(0, 0, 22, 22)
															 styleMask:NSWindowStyleMaskBorderless
															   backing:NSBackingStoreBuffered
																 defer:NO];
		NSButton *sameBtn2 = [[NSButton alloc] initWithFrame:NSMakeRect(0, 0, 22, 22)];
		sameBtn2.toolTip = @"__vgd_tray_2_1__";
		[sameRectWin2.contentView addSubview:sameBtn2];

		NSArray<NSWindow *> *sameRectWins = @[ sameRectWin1, sameRectWin2 ];

		// 2a. Sentinel tooltip disambiguates two buttons sharing rect (0, 0, 22, 22).
		vgd_macos::StatusButtonLookupStatus st = vgd_macos::StatusButtonLookupStatus::NotFound;
		vgd_macos::StatusButtonQuery q_sentinel;
		q_sentinel.match_any_button = true;
		q_sentinel.has_tooltip = true;
		q_sentinel.tooltip = "__vgd_tray_2_1__";
		q_sentinel.has_cocoa_rect = true;
		q_sentinel.cocoa_rect = [sameRectWin2 convertRectToScreen:sameBtn2.frame];
		NSButton *found_sentinel = vgd_macos::find_status_bar_button(sameRectWins, q_sentinel, &st);
		const bool sentinel_ok = (found_sentinel == sameBtn2) && (st == vgd_macos::StatusButtonLookupStatus::Found);

		// 2b. Rect tie with no tooltip rejects as Ambiguous (never returns first button).
		vgd_macos::StatusButtonQuery q_tie_rect;
		q_tie_rect.match_any_button = true;
		q_tie_rect.has_cocoa_rect = true;
		q_tie_rect.cocoa_rect = [sameRectWin1 convertRectToScreen:sameBtn1.frame];
		NSButton *found_tie_rect = vgd_macos::find_status_bar_button(sameRectWins, q_tie_rect, &st);
		const bool tie_rect_ok = (found_tie_rect == nil) && (st == vgd_macos::StatusButtonLookupStatus::Ambiguous);

		// 2c. Duplicate tooltip + identical rect (and duplicate tooltip with no rect) rejects as Ambiguous.
		sameBtn1.toolTip = @"Shared";
		sameBtn2.toolTip = @"Shared";
		vgd_macos::StatusButtonQuery q_dup_tip;
		q_dup_tip.match_any_button = true;
		q_dup_tip.has_tooltip = true;
		q_dup_tip.tooltip = "Shared";
		NSButton *found_dup_tip = vgd_macos::find_status_bar_button(sameRectWins, q_dup_tip, &st);
		const bool dup_tip_ok = (found_dup_tip == nil) && (st == vgd_macos::StatusButtonLookupStatus::Ambiguous);

		q_dup_tip.has_cocoa_rect = true;
		q_dup_tip.cocoa_rect = [sameRectWin1 convertRectToScreen:sameBtn1.frame];
		NSButton *found_dup_tip_rect = vgd_macos::find_status_bar_button(sameRectWins, q_dup_tip, &st);
		const bool dup_tip_rect_ok = (found_dup_tip_rect == nil) && (st == vgd_macos::StatusButtonLookupStatus::Ambiguous);

		// 2d. Non-matching tooltip returns NotFound even when 1 button exists and rect matches.
		vgd_macos::StatusButtonQuery q_miss_tip;
		q_miss_tip.match_any_button = true;
		q_miss_tip.has_tooltip = true;
		q_miss_tip.tooltip = "__missing__";
		q_miss_tip.has_cocoa_rect = true;
		q_miss_tip.cocoa_rect = [sameRectWin1 convertRectToScreen:sameBtn1.frame];
		NSButton *found_miss = vgd_macos::find_status_bar_button(@[ sameRectWin1 ], q_miss_tip, &st);
		const bool miss_tip_ok = (found_miss == nil) && (st == vgd_macos::StatusButtonLookupStatus::NotFound);

		// 2e. Distinct screen rects match uniquely by rect when no tooltip is provided.
		NSWindow *win1 = [[NSWindow alloc] initWithContentRect:NSMakeRect(100, 900, 22, 22)
													 styleMask:NSWindowStyleMaskBorderless
													   backing:NSBackingStoreBuffered
														 defer:NO];
		win1.appearance = [NSAppearance appearanceNamed:NSAppearanceNameDarkAqua];
		NSButton *btn1 = [[NSButton alloc] initWithFrame:NSMakeRect(0, 0, 22, 22)];
		btn1.bordered = NO;
		btn1.imagePosition = NSImageOnly;
		btn1.image = make_solid_bitmap_image(44, 44, 255, 0, 0, 255);
		btn1.imageScaling = NSImageScaleProportionallyUpOrDown;
		btn1.toolTip = @"Npcify";
		[win1.contentView addSubview:btn1];

		NSWindow *win2 = [[NSWindow alloc] initWithContentRect:NSMakeRect(200, 900, 22, 22)
													 styleMask:NSWindowStyleMaskBorderless
													   backing:NSBackingStoreBuffered
																 defer:NO];
		NSButton *btn2 = [[NSButton alloc] initWithFrame:NSMakeRect(0, 0, 22, 22)];
		btn2.bordered = NO;
		btn2.imagePosition = NSImageOnly;
		btn2.image = make_solid_bitmap_image(36, 36, 0, 128, 255, 255);
		btn2.imageScaling = NSImageScaleProportionallyUpOrDown;
		btn2.toolTip = @"Other";
		[win2.contentView addSubview:btn2];

		NSArray<NSWindow *> *wins = @[ win1, win2 ];
		vgd_macos::StatusButtonQuery q_rect;
		q_rect.match_any_button = true;
		q_rect.has_cocoa_rect = true;
		q_rect.cocoa_rect = [win2 convertRectToScreen:btn2.frame];
		NSButton *found_rect = vgd_macos::find_status_bar_button(wins, q_rect, &st);
		const bool distinct_rect_ok = (found_rect == btn2) && (st == vgd_macos::StatusButtonLookupStatus::Found);

		// 2f. allow_hidpi=false (display_scale=1.0 on a 1728x1117 pt screen): Godot reports
		// status_indicator_get_rect in 1x coordinates, so display_scale=1.0 recovers Cocoa (200, 900, 22, 22).
		const double screen_min_x = 0.0;
		const double screen_max_y = 1117.0;
		const NSRect low_dpi_cocoa = vgd_macos::godot_rect_to_cocoa_rect(
				200.0, 1117.0 - (900.0 + 22.0), 22.0, 22.0, screen_min_x, screen_max_y, 1.0);
		vgd_macos::StatusButtonQuery q_low_dpi;
		q_low_dpi.match_any_button = true;
		q_low_dpi.has_cocoa_rect = true;
		q_low_dpi.cocoa_rect = low_dpi_cocoa;
		NSButton *found_low_dpi = vgd_macos::find_status_bar_button(wins, q_low_dpi, &st);
		const bool low_dpi_ok = (found_low_dpi == btn2) && (st == vgd_macos::StatusButtonLookupStatus::Found);

		const bool lookup_ok = sentinel_ok && tie_rect_ok && dup_tip_ok && dup_tip_rect_ok &&
				miss_tip_ok && distinct_rect_ok && low_dpi_ok;

		// 3. Real off-screen rendering & state checks across template true -> false on 44x44 red bitmap.
		const SampledRGBA px_before = render_button_center_pixel(btn1);
		NSImage *orig_img = btn1.image;

		vgd_macos::TrayIconPointSize applied1;
		const bool ok_on = vgd_macos::apply_status_button_template(btn1, true, 22.0, 0.0, &applied1);
		NSImage *templated_img = btn1.image;
		NSImageRep *rep1 = templated_img.representations.firstObject;
		const SampledRGBA px_template = render_button_center_pixel(btn1);
		const bool template_on_ok = ok_on &&
				(templated_img != orig_img) &&
				templated_img.isTemplate == YES &&
				near(templated_img.size.width, 22.0) &&
				near(templated_img.size.height, 22.0) &&
				rep1.pixelsWide == 44 &&
				rep1.pixelsHigh == 44 &&
				btn1.imageScaling == NSImageScaleProportionallyDown &&
				is_vivid_red(px_before) &&
				is_monochrome(px_template);

		// Toggle template=false back off: must copy NSImage, restore size (44x44), restore
		// NSImageScaleProportionallyUpOrDown, and actually re-render vivid red pixels!
		const bool ok_off = vgd_macos::apply_status_button_template(btn1, false, 22.0, 0.0);
		NSImage *restored_img = btn1.image;
		NSImageRep *rep1_off = restored_img.representations.firstObject;
		const SampledRGBA px_restored = render_button_center_pixel(btn1);
		const bool template_off_state_ok = ok_off &&
				(restored_img != templated_img) &&
				restored_img.isTemplate == NO &&
				near(restored_img.size.width, 44.0) &&
				near(restored_img.size.height, 44.0) &&
				rep1_off.pixelsWide == 44 &&
				rep1_off.pixelsHigh == 44 &&
				btn1.imageScaling == NSImageScaleProportionallyUpOrDown;
		const bool template_off_pixels_ok = is_vivid_red(px_restored) && pixels_match(px_restored, px_before);

		// 4. 36x36 @2x -> 18x18 pt, and 24x24 intermediate -> 22x22 pt (not halved to 12x12 pt).
		vgd_macos::TrayIconPointSize applied36;
		const bool ok_36 = vgd_macos::apply_status_button_template(btn2, true, 22.0, 0.0, &applied36);
		NSImageRep *rep2 = btn2.image.representations.firstObject;
		const bool template_36_ok = ok_36 &&
				btn2.image.isTemplate == YES &&
				near(btn2.image.size.width, 18.0) &&
				near(btn2.image.size.height, 18.0) &&
				rep2.pixelsWide == 36 &&
				rep2.pixelsHigh == 36;

		NSButton *btn24 = [[NSButton alloc] initWithFrame:NSMakeRect(0, 0, 22, 22)];
		btn24.image = make_solid_bitmap_image(24, 24, 255, 0, 0, 255);
		btn24.imageScaling = NSImageScaleProportionallyUpOrDown;
		vgd_macos::TrayIconPointSize applied24;
		const bool ok_24 = vgd_macos::apply_status_button_template(btn24, true, 22.0, 0.0, &applied24);
		const bool template_24_ok = ok_24 &&
				btn24.image.isTemplate == YES &&
				near(btn24.image.size.width, 22.0) &&
				near(btn24.image.size.height, 22.0) &&
				btn24.imageScaling == NSImageScaleProportionallyDown;

		const bool all_ok = math_ok && lookup_ok && template_on_ok && template_off_state_ok &&
				template_off_pixels_ok && template_36_ok && template_24_ok;
		std::string failures;
		auto fail = [&](const char *name) {
			if (!failures.empty()) failures += ",";
			failures += "\"";
			failures += name;
			failures += "\"";
		};
		if (!math_ok) fail("math");
		if (!lookup_ok) fail("lookup");
		if (!template_on_ok) fail("template44");
		if (!template_off_state_ok) fail("templateOffState");
		if (!template_off_pixels_ok) fail("templateOffPixels");
		if (!template_36_ok) fail("template36");
		if (!template_24_ok) fail("template24");
		std::printf(
				"TRAY_ICON {\"math\":%s,\"lookup\":%s,\"template44\":%s,\"templateOffState\":%s,\"templateOffPixels\":%s,"
				"\"template36\":%s,\"template24\":%s,"
				"\"pxBefore\":[%.0f,%.0f,%.0f,%.0f],\"pxTemplate\":[%.0f,%.0f,%.0f,%.0f],\"pxRestored\":[%.0f,%.0f,%.0f,%.0f],"
				"\"failures\":[%s]}\n",
				math_ok ? "true" : "false",
				lookup_ok ? "true" : "false",
				template_on_ok ? "true" : "false",
				template_off_state_ok ? "true" : "false",
				template_off_pixels_ok ? "true" : "false",
				template_36_ok ? "true" : "false",
				template_24_ok ? "true" : "false",
				px_before.r, px_before.g, px_before.b, px_before.a,
				px_template.r, px_template.g, px_template.b, px_template.a,
				px_restored.r, px_restored.g, px_restored.b, px_restored.a,
				failures.c_str());
		return all_ok ? 0 : 1;
	}
}
