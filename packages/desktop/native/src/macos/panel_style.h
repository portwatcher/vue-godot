// Non-activating panel style on an NSWindow that is not an NSPanel.
#pragma once

#import <AppKit/AppKit.h>

namespace vgd_macos {

// Godot creates every window as GodotWindow (an NSWindow subclass), never an
// NSPanel. macOS lets a regular app's window float over another app's
// full-screen Space when it is a non-activating panel, which AppKit reads
// from -styleMask (NSWindowStyleMaskNonactivatingPanel). For a flagged window
// -styleMask reports that bit and -setStyleMask: keeps it out of what the
// window stores; other windows of the class are unchanged.
bool set_nonactivating_panel_style(NSWindow *window, bool enabled);
bool has_nonactivating_panel_style(NSWindow *window);

} // namespace vgd_macos
