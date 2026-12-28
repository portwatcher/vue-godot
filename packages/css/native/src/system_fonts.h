#pragma once

#include <godot_cpp/variant/packed_string_array.hpp>
#include <godot_cpp/variant/string.hpp>

namespace godot::system_fonts {

/// The same answers as `OS.get_system_font_path_for_text` and `OS.get_system_font_path`.
///
/// On macOS and iOS, `path_of` gives nothing for a font that the device does not have. macOS would download some of these, and
/// Godot waits for it.
///
/// On Android, the first question to Godot takes more than 0.2 s on a phone: Godot asks Java for each of about 300 files
/// whether it exists. This reads the list of fonts itself, in a few milliseconds.
PackedStringArray paths_for_text(const String &name, const String &text, const String &locale, const String &script, int weight, bool italic);
String path_of(const String &name, int weight, bool italic);

} // namespace godot::system_fonts
