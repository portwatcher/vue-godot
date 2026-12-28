#pragma once

#include <cstdint>
#include <string>
#include <vector>

/// PingFang of iOS 18 and later has its outlines only in a format of Apple (`hvgl`), which Godot cannot read, and iOS has no
/// other font for simplified Chinese. Core Text can still tell the outline of each glyph. This writes them as a TrueType font.
///
/// It takes about a second for each weight, so the file stays in a folder of the caller. Only the library for iOS has this. It
/// knows nothing of Godot, so that threads and tests can use it.
namespace apple_outlines {

/// The weight of the cut that `truetype` takes.
int weight_of_cut(int wanted);

/// A font file in memory with each character of a font. `family` is `pingfang` and the ending of a language, in small letters.
/// Empty when the system does not have the font. `folder` keeps it for the next start; it can be empty.
std::vector<uint8_t> truetype(const std::string &family, int weight, const std::string &folder);

} // namespace apple_outlines
