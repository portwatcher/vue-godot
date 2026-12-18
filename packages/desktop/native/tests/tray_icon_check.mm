// Checks native/src/macos/tray_icon.mm on real AppKit without ordering any
// window or status item on screen (NSApplicationActivationPolicyProhibited).
// Verifies 1x/2x/4x point sizing, NSImage.isTemplate toggling, NSBitmapImageRep
// preservation, NSImageScaleProportionallyDown, and multi-button lookup.
// Prints TRAY_ICON {json}.
#import <AppKit/AppKit.h>

#include <cmath>
#include <cstdio>

#include "../src/macos/tray_icon.h"

namespace {

NSImage *make_bitmap_image(NSInteger pixels_w, NSInteger pixels_h) {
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
	NSImage *img = [[NSImage alloc] initWithSize:NSMakeSize(pixels_w, pixels_h)];
	[img addRepresentation:rep];
	return img;
}

bool near(double a, double b) {
	return std::fabs(a - b) < 0.01;
}

} // namespace

int main() {
	@autoreleasepool {
		[NSApplication sharedApplication];
		[NSApp setActivationPolicy:NSApplicationActivationPolicyProhibited];

		// 1. Point size math across 1x, 2x, 4x, and non-square inputs.
		auto p18 = vgd_macos::tray_icon_point_size(18, 18, 22, 2);
		auto p22 = vgd_macos::tray_icon_point_size(22, 22, 22, 2);
		auto p36 = vgd_macos::tray_icon_point_size(36, 36, 22, 2);
		auto p44 = vgd_macos::tray_icon_point_size(44, 44, 22, 2);
		auto p88 = vgd_macos::tray_icon_point_size(88, 88, 22, 2);
		auto pRect = vgd_macos::tray_icon_point_size(32, 40, 22, 2);
		const bool math_ok = near(p18.width, 18) && near(p18.height, 18) &&
				near(p22.width, 22) && near(p22.height, 22) &&
				near(p36.width, 18) && near(p36.height, 18) &&
				near(p44.width, 22) && near(p44.height, 22) &&
				near(p88.width, 22) && near(p88.height, 22) &&
				near(pRect.width, 16) && near(pRect.height, 20);

		// 2. Real NSImage + NSButton template toggle with 44x44 2x bitmap (never ordered on screen).
		NSWindow *win1 = [[NSWindow alloc] initWithContentRect:NSMakeRect(100, 900, 22, 22)
													 styleMask:NSWindowStyleMaskBorderless
													   backing:NSBackingStoreBuffered
														 defer:NO];
		NSButton *btn1 = [[NSButton alloc] initWithFrame:NSMakeRect(0, 0, 22, 22)];
		btn1.image = make_bitmap_image(44, 44);
		btn1.imageScaling = NSImageScaleProportionallyUpOrDown;
		btn1.toolTip = @"Npcify";
		[win1.contentView addSubview:btn1];

		NSWindow *win2 = [[NSWindow alloc] initWithContentRect:NSMakeRect(200, 900, 22, 22)
													 styleMask:NSWindowStyleMaskBorderless
													   backing:NSBackingStoreBuffered
														 defer:NO];
		NSButton *btn2 = [[NSButton alloc] initWithFrame:NSMakeRect(0, 0, 22, 22)];
		btn2.image = make_bitmap_image(36, 36);
		btn2.toolTip = @"Other";
		[win2.contentView addSubview:btn2];

		NSArray<NSWindow *> *wins = @[ win1, win2 ];

		// Lookup by tooltip and by screen rect disambiguates multiple status buttons.
		vgd_macos::StatusButtonQuery q_tip;
		q_tip.match_any_button = true;
		q_tip.has_tooltip = true;
		q_tip.tooltip = "Npcify";
		NSButton *found_tip = vgd_macos::find_status_bar_button(wins, q_tip);

		vgd_macos::StatusButtonQuery q_rect;
		q_rect.match_any_button = true;
		q_rect.has_cocoa_rect = true;
		q_rect.cocoa_rect = [win2 convertRectToScreen:btn2.frame];
		NSButton *found_rect = vgd_macos::find_status_bar_button(wins, q_rect);

		const bool lookup_ok = (found_tip == btn1) && (found_rect == btn2);

		// Apply template=true to 44x44 -> 22x22 pt while keeping 44x44 backing pixels.
		vgd_macos::TrayIconPointSize applied1;
		const bool ok_on = vgd_macos::apply_status_button_template(btn1, true, 22.0, 2.0, &applied1);
		NSImageRep *rep1 = btn1.image.representations.firstObject;
		const bool template_on_ok = ok_on &&
				btn1.image.isTemplate == YES &&
				near(btn1.image.size.width, 22.0) &&
				near(btn1.image.size.height, 22.0) &&
				rep1.pixelsWide == 44 &&
				rep1.pixelsHigh == 44 &&
				btn1.imageScaling == NSImageScaleProportionallyDown;

		// Apply template=true to 36x36 -> 18x18 pt while keeping 36x36 backing pixels.
		vgd_macos::TrayIconPointSize applied2;
		const bool ok_36 = vgd_macos::apply_status_button_template(btn2, true, 22.0, 2.0, &applied2);
		NSImageRep *rep2 = btn2.image.representations.firstObject;
		const bool template_36_ok = ok_36 &&
				btn2.image.isTemplate == YES &&
				near(btn2.image.size.width, 18.0) &&
				near(btn2.image.size.height, 18.0) &&
				rep2.pixelsWide == 36 &&
				rep2.pixelsHigh == 36;

		// Toggle template=false back off.
		const bool ok_off = vgd_macos::apply_status_button_template(btn1, false, 22.0, 2.0);
		const bool template_off_ok = ok_off && btn1.image.isTemplate == NO;

		const bool all_ok = math_ok && lookup_ok && template_on_ok && template_36_ok && template_off_ok;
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
		if (!template_36_ok) fail("template36");
		if (!template_off_ok) fail("templateOff");
		std::printf(
				"TRAY_ICON {\"math\":%s,\"lookup\":%s,\"template44\":%s,\"template36\":%s,\"templateOff\":%s,\"failures\":[%s]}\n",
				math_ok ? "true" : "false",
				lookup_ok ? "true" : "false",
				template_on_ok ? "true" : "false",
				template_36_ok ? "true" : "false",
				template_off_ok ? "true" : "false",
				failures.c_str());
		return all_ok ? 0 : 1;
	}
}
