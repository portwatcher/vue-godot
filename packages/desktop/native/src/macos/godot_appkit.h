// AppKit helpers around Godot's own macOS window and application classes.
// Plain AppKit (no Godot types): scripts/check-godot-appkit.mjs compiles
// godot_appkit.mm with native/tests/godot_appkit_check.mm and checks it.
#pragma once

#import <AppKit/AppKit.h>

namespace vgd_macos {

// A click on the window no longer activates the app: NSPanel's non-activating
// behaviour through -[NSWindow _setPreventsActivation:] (undocumented AppKit,
// guarded). The style mask is left alone: Godot reads "borderless" as
// styleMask == NSWindowStyleMaskBorderless, and a window that reports one more
// bit is rebuilt with a title bar and a shadow on its next show. Returns false
// where AppKit lacks the selector.
bool set_prevents_activation(NSWindow *window, bool enabled);
bool prevents_activation(NSWindow *window);

// Godot's GodotApplication runs a workaround when the app was not started by
// Launch Services (from a terminal, or by a process that runs the executable
// itself): it activates SystemUIServer, makes the process a foreground
// application (TransformProcessType) and activates it. A prohibited
// activation policy does not stop that. While skip() returns true the
// workaround is skipped and skipped() is called. Returns false where Godot has
// no such method (the guard then does nothing).
bool install_unbundled_activation_guard(bool (*skip)(void), void (*skipped)(void));

} // namespace vgd_macos
