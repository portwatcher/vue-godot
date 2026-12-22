#include "fonts.h"

#include <godot_cpp/classes/file_access.hpp>
#include <godot_cpp/classes/os.hpp>

#include <algorithm>
#include <climits>

namespace godot {

namespace {

constexpr int METRICS_SIZE = 1000;
/// From this weight on, a font without a bold cut is drawn thicker.
constexpr int BOLD = 600;
/// Thickness that Godot adds to the outline of a glyph, as a part of the font size.
constexpr double EMBOLDEN = 0.6;

bool in(char32_t c, char32_t from, char32_t to) {
	return c >= from && c <= to;
}

bool is_kana(char32_t c) {
	return in(c, 0x3041, 0x30FF) || in(c, 0x31F0, 0x31FF) || in(c, 0xFF66, 0xFF9F);
}

bool is_hangul(char32_t c) {
	return in(c, 0x1100, 0x11FF) || in(c, 0x3130, 0x318F) || in(c, 0xA960, 0xA97F) || in(c, 0xAC00, 0xD7FF);
}

/// Letters and punctuation that need an East Asian font.
bool is_east_asian(char32_t c) {
	return is_hangul(c) || in(c, 0x2E80, 0x31FF) || in(c, 0x3200, 0x9FFF) || in(c, 0xF900, 0xFAFF) || in(c, 0xFE30, 0xFE4F) || in(c, 0xFF00, 0xFFEF) || in(c, 0x20000, 0x3FFFF);
}

struct Script {
	/// Name of the script for the system, the suffix of the fonts that hold several languages in one file, and the
	/// font of macOS.
	const char *code;
	const char *suffix;
	const char *mac;
};

/// The language of the text decides, then its letters, then the language of the device.
Script script_of(const String &language, char32_t sample) {
	const Script japanese = { "Jpan", " jp", "Hiragino Sans" }, korean = { "Kore", " kr", "Apple SD Gothic Neo" };
	const auto known = [&](const String &tag, Script &out) {
		const String l = tag.to_lower().replace("_", "-");
		if (l.begins_with("ja")) {
			out = japanese;
		} else if (l.begins_with("ko")) {
			out = korean;
		} else if (l.begins_with("zh")) {
			if (l.contains("hk")) {
				out = { "Hant", " hk", "PingFang HK" };
			} else if (l.contains("hant") || l.contains("tw") || l.contains("mo")) {
				out = { "Hant", " tc", "PingFang TC" };
			} else {
				out = { "Hans", " sc", "PingFang SC" };
			}
		} else {
			return false;
		}
		return true;
	};
	Script out = { "Hans", " sc", "PingFang SC" };
	if (known(language, out)) {
		return out;
	}
	if (is_kana(sample)) {
		return japanese;
	}
	if (is_hangul(sample)) {
		return korean;
	}
	known(OS::get_singleton()->get_locale(), out);
	return out;
}

bool is_generic(const String &family) {
	return family == "sans-serif" || family == "serif" || family == "monospace" || family == "cursive" || family == "fantasy" || family.begins_with("ui-") || family == "system-ui" || family == "math" || family == "emoji";
}

bool is_serif(const String &path) {
	return path.get_file().to_lower().contains("serif");
}

/// The files that the system names for a letter, best first.
PackedStringArray system_fonts(const String &kind, char32_t sample, const String &language, const Script &script, int weight, bool italic) {
	OS *os = OS::get_singleton();
	PackedStringArray found = os->get_system_font_path_for_text(kind, String::chr(sample), language, script.code, weight, 100, italic);
	// Android names a script only for Chinese, so it does not find the sans-serif file for Japanese and Korean. That file
	// holds all of these languages.
	found.append_array(os->get_system_font_path_for_text(kind, String::chr(sample), "zh_Hans", "Hans", weight, 100, italic));
	for (int64_t i = 0; i < found.size(); i++) {
		found.set(i, found[i].get_slice("::", 0));
	}
	return found;
}

/// `U+0-FF, U+4??`
std::vector<std::pair<char32_t, char32_t>> parse_ranges(const String &text) {
	std::vector<std::pair<char32_t, char32_t>> out;
	const PackedStringArray parts = text.to_lower().split(",", false);
	for (int64_t i = 0; i < parts.size(); i++) {
		const String part = parts[i].strip_edges().trim_prefix("u+");
		const PackedStringArray ends = part.split("-");
		const String first = ends[0].replace("?", "0");
		const String last = (ends.size() > 1 ? ends[1] : ends[0]).replace("?", "f");
		if (first.is_valid_hex_number() && last.is_valid_hex_number()) {
			out.emplace_back(char32_t(first.hex_to_int()), char32_t(last.hex_to_int()));
		}
	}
	return out;
}

} // namespace

Fonts::~Fonts() {
	for (const std::unique_ptr<Reading> &reading : readings) {
		reading->thread.join();
	}
	for (const Font &font : fonts) {
		for (const Member &member : font.members) {
			ts->free_rid(member.rid);
			for (const KeyValue<int, RID> &size : member.sizes) {
				ts->free_rid(size.value);
			}
		}
	}
}

void Fonts::add_face(const String &family, const PackedByteArray &data, const String &ranges) {
	Face face;
	face.family = family.to_lower();
	face.data = data;
	face.ranges = parse_ranges(ranges);
	faces.push_back(face);
}

/// A font object for each weight and slant. `create_font_linked_variation` does not
/// work here: linked fonts share the axis coordinates of their base font, so the last
/// weight would apply to all of them. The file bytes are shared, not copied.
RID Fonts::cut(const PackedByteArray &data, int weight, bool italic, float optical_size) const {
	const RID font = ts->create_font();
	ts->font_set_data(font, data);
	ts->font_set_antialiasing(font, TextServer::FONT_ANTIALIASING_GRAY);
	// Chrome places glyphs at fractions of a pixel and does not hint on high-density screens.
	ts->font_set_hinting(font, TextServer::HINTING_NONE);
	ts->font_set_subpixel_positioning(font, TextServer::SUBPIXEL_POSITIONING_ONE_QUARTER);
	ts->font_set_keep_rounding_remainders(font, true);
	ts->font_set_allow_system_fallback(font, true);
	// Glyphs have the pixels of the screen. Sizes and advances stay in CSS pixels.
	ts->font_set_oversampling(font, pixel_ratio);
	Dictionary axes;
	axes[ts->name_to_tag("wght")] = weight;
	if (optical_size > 0.0f) {
		axes[ts->name_to_tag("opsz")] = optical_size;
	}
	ts->font_set_variation_coordinates(font, axes);
	if (italic) {
		ts->font_set_transform(font, Transform2D(1.0, 0.0, 0.2, 1.0, 0.0, 0.0));
	}
	return font;
}

Fonts::Member Fonts::member_of(const Face &face, int weight, bool italic) const {
	Member member;
	member.rid = cut(face.data, weight, italic);
	member.ranges = face.ranges;
	const Variant axis = ts->font_supported_variation_list(member.rid).get(ts->name_to_tag("opsz"), Variant());
	if (axis.get_type() == Variant::VECTOR3I) {
		const Vector3i ends = axis;
		member.data = face.data;
		member.optical = Vector2i(ends.x, ends.y);
	}
	return member;
}

/// `font-optical-sizing: auto`: the axis follows the font size in CSS pixels. Moving sizes take steps of half a pixel.
RID Fonts::at_size(Member &member, const Font &font, float size) {
	if (member.data.is_empty()) {
		return member.rid;
	}
	const int key = int(std::lround(std::clamp(size, float(member.optical.x), float(member.optical.y)) * 2.0f));
	const RID *known = member.sizes.getptr(key);
	return known ? *known : member.sizes.insert(key, cut(member.data, font.weight, font.italic, float(key) / 2.0f))->value;
}

void Fonts::set_pixel_ratio(float ratio) {
	pixel_ratio = ratio;
	for (const Font &font : fonts) {
		for (const Member &member : font.members) {
			ts->font_set_oversampling(member.rid, ratio);
			for (const KeyValue<int, RID> &size : member.sizes) {
				ts->font_set_oversampling(size.value, ratio);
			}
		}
	}
}

/// The files have up to 80 MB, and to read one takes longer than all the rest of a first layout.
void Fonts::read_ahead(const String &path) {
	const bool known = files.has(path) || std::any_of(readings.begin(), readings.end(), [&](const auto &reading) { return reading->path == path; });
	FILE *file = known || path.is_empty() ? nullptr : std::fopen(path.utf8().get_data(), "rb");
	if (file == nullptr) {
		return;
	}
	std::fseek(file, 0, SEEK_END);
	const long size = std::ftell(file);
	std::rewind(file);
	if (size <= 0) {
		std::fclose(file);
		return;
	}
	readings.push_back(std::make_unique<Reading>());
	Reading *reading = readings.back().get();
	reading->path = path;
	reading->file = file;
	reading->data.resize(size);
	// The thread sees only this memory and the file, and nothing of Godot.
	uint8_t *into = reading->data.ptrw();
	reading->thread = std::thread([reading, into, size] {
		reading->whole = std::fread(into, 1, size_t(size), reading->file) == size_t(size);
		std::fclose(reading->file);
	});
}

const PackedByteArray &Fonts::contents(const String &path) {
	for (size_t i = 0; i < readings.size(); i++) {
		if (readings[i]->path == path) {
			readings[i]->thread.join();
			if (readings[i]->whole) {
				files[path] = readings[i]->data;
			}
			readings.erase(readings.begin() + int64_t(i));
			break;
		}
	}
	if (!files.has(path)) {
		files[path] = FileAccess::get_file_as_bytes(path);
	}
	return files[path];
}

void Fonts::warm(const PackedStringArray &languages) {
	OS *os = OS::get_singleton();
	for (int64_t i = 0; i < languages.size(); i++) {
		const String language = languages[i].strip_edges();
		const Script script = script_of(language, 0);
		const String code = script.code;
		const char32_t sample = code == "Jpan" ? U'あ' : (code == "Kore" ? U'한' : U'永');
		for (const int weight : { 400, 700 }) {
			if (os->get_name() == "macOS") {
				read_ahead(os->get_system_font_path(script.mac, weight));
				continue;
			}
			const PackedStringArray found = system_fonts("sans-serif", sample, language, script, weight, false);
			for (int64_t f = 0; f < found.size(); f++) {
				if (!is_serif(found[f])) {
					read_ahead(found[f]);
					break;
				}
			}
		}
	}
}

/// Opens the face of a font file that fits best. `name` ends in the wanted language, or is the whole name of the font.
RID Fonts::open_system(const String &path, const String &name, const Font &font, char32_t sample) {
	const PackedByteArray &data = contents(path);
	if (data.is_empty()) {
		return RID();
	}
	const RID rid = cut(data, font.weight, font.italic);
	int64_t best = -1;
	int64_t best_cost = LLONG_MAX;
	for (int64_t i = 0; i < ts->font_get_face_count(rid); i++) {
		ts->font_set_face_index(rid, i);
		const bool named = ts->font_get_name(rid).to_lower().ends_with(name);
		const int64_t cost = (named ? 0 : 10000) + Math::abs(ts->font_get_weight(rid) - font.weight);
		if (cost < best_cost) {
			best = i;
			best_cost = cost;
		}
	}
	if (best >= 0) {
		ts->font_set_face_index(rid, best);
		if (ts->font_has_char(rid, sample)) {
			const bool axis = ts->font_supported_variation_list(rid).has(ts->name_to_tag("wght"));
			if (!axis && font.weight >= BOLD && ts->font_get_weight(rid) < BOLD) {
				ts->font_set_embolden(rid, EMBOLDEN);
			}
			return rid;
		}
	}
	ts->free_rid(rid);
	return RID();
}

/// A font of the device by its name, or one with letters of the same width.
RID Fonts::open_named(const String &family, const Font &font) {
	OS *os = OS::get_singleton();
	String name = family;
	if (family == "monospace") {
		name = os->get_name() == "macOS" ? "menlo" : "monospace";
	}
	const String path = os->get_system_font_path(name, font.weight, 100, font.italic);
	if (path.is_empty()) {
		return RID();
	}
	const RID rid = open_system(path, name, font, U'a');
	// The system can answer with another font.
	if (rid.is_valid() && family != "monospace" && ts->font_get_name(rid).to_lower() != name) {
		ts->free_rid(rid);
		return RID();
	}
	return rid;
}

/// Exported games break lines only at spaces unless they carry the line-breaking data of Godot.
void Fonts::check_line_breaks() {
	if (checked_breaks || fonts.empty() || fonts[0].members.empty()) {
		return;
	}
	checked_breaks = true;
	const RID probe = ts->create_shaped_text();
	TypedArray<RID> chain;
	chain.push_back(fonts[0].members[0].rid);
	ts->shaped_text_add_string(probe, String::utf8("字字"), chain, 16);
	if (ts->shaped_text_get_line_breaks(probe, 0.01, 0, TextServer::BREAK_MANDATORY | TextServer::BREAK_WORD_BOUND).size() < 4) {
		WARN_PRINT("CssSurface: Chinese, Japanese and other text without spaces cannot wrap. Turn on the project setting internationalization/locale/include_text_server_data.");
	}
	ts->free_rid(probe);
}

/// Adds the first system font of the family list that has the letter, or else the one for the language.
void Fonts::add_system(Font &font, char32_t sample) {
	font.complete = true;
	check_line_breaks();
	OS *os = OS::get_singleton();
	const auto add = [&](const String &path, const String &name) {
		const RID rid = path.is_empty() ? RID() : open_system(path, name, font, sample);
		if (rid.is_valid()) {
			Member member;
			member.rid = rid;
			font.members.push_back(member);
		}
		return rid.is_valid();
	};
	for (int64_t i = 0; i < font.families.size(); i++) {
		const String &family = font.families[i];
		const bool own = std::any_of(faces.begin(), faces.end(), [&](const Face &face) { return face.family == family; });
		if (!own && !is_generic(family) && add(os->get_system_font_path(family, font.weight, 100, font.italic), family)) {
			return;
		}
	}
	const Script script = script_of(font.language, sample);
	if (os->get_name() == "macOS" && add(os->get_system_font_path(script.mac, font.weight, 100, font.italic), String(script.mac).to_lower())) {
		return;
	}
	const bool serif = font.families.has("serif") || font.families.has("ui-serif");
	const char *kind = serif ? "serif" : "sans-serif";
	const PackedStringArray found = system_fonts(kind, sample, font.language, script, font.weight, font.italic);
	// The style that was asked for first. A serif font is better than an empty box.
	for (const bool wanted : { true, false }) {
		for (int64_t i = 0; i < found.size(); i++) {
			if (is_serif(found[i]) == (serif == wanted) && add(found[i], script.suffix)) {
				return;
			}
		}
	}
}

uint32_t Fonts::open(const String &families, int weight, bool italic, const String &language) {
	Font font;
	font.weight = weight;
	font.italic = italic;
	font.language = language;
	font.families = families.to_lower().split(",");
	for (int64_t i = 0; i < font.families.size(); i++) {
		const String name = font.families[i].strip_edges();
		font.families[i] = name;
		const size_t first = font.members.size();
		for (const Face &face : faces) {
			if (face.family == name) {
				font.members.push_back(member_of(face, weight, italic));
				font.ranged = font.ranged || !face.ranges.empty();
			}
		}
		// The first family that exists gives the letters. Without one the first file of the application does.
		if (font.members.empty() && !name.is_empty() && (name == "monospace" || !is_generic(name))) {
			const RID rid = open_named(name, font);
			if (rid.is_valid()) {
				Member member;
				member.rid = rid;
				font.members.push_back(member);
			}
		}
		if (is_generic(name) && name != "monospace" && !name.begins_with("ui-") && font.members.empty() && !faces.empty()) {
			font.members.push_back(member_of(faces[0], weight, italic));
		}
		// A family in several files: the one with the basic letters is the one that most text needs.
		std::stable_partition(font.members.begin() + int64_t(first), font.members.end(), [&](const Member &member) { return ts->font_has_char(member.rid, 'a'); });
	}
	if (font.members.empty() && !faces.empty()) {
		font.members.push_back(member_of(faces[0], weight, italic));
	}
	if (font.members.empty()) {
		ERR_PRINT("CssSurface: call add_font() before the first layout.");
	} else {
		font.ascent = float(ts->font_get_ascent(font.members[0].rid, METRICS_SIZE)) / METRICS_SIZE;
		font.descent = float(ts->font_get_descent(font.members[0].rid, METRICS_SIZE)) / METRICS_SIZE;
	}
	fonts.push_back(font);
	return uint32_t(fonts.size() - 1);
}

/// Cuts the text where other fonts may take part, so that a file only gives the characters of its `unicode-range`.
void Fonts::split(uint32_t id, float size, const String &text, std::vector<Part> &out) {
	Font &font = fonts[id];
	const int64_t length = text.length();
	if (!font.complete) {
		for (int64_t i = 0; i < length; i++) {
			const char32_t c = text[i];
			if (is_east_asian(c) && std::none_of(font.members.begin(), font.members.end(), [&](const Member &member) { return ts->font_has_char(member.rid, c); })) {
				add_system(font, c);
				break;
			}
		}
	}
	const auto may = [&](const Member &member, char32_t c) {
		return member.ranges.empty() || std::any_of(member.ranges.begin(), member.ranges.end(), [c](const auto &range) { return in(c, range.first, range.second); });
	};
	const auto mask_of = [&](char32_t c) {
		uint64_t mask = 0;
		for (size_t m = 0; m < MIN(font.members.size(), size_t(64)); m++) {
			mask |= uint64_t(may(font.members[m], c)) << m;
		}
		return mask;
	};
	const uint64_t all = font.members.size() >= 64 ? UINT64_MAX : (uint64_t(1) << font.members.size()) - 1;
	uint64_t now = font.ranged && length > 0 ? mask_of(text[0]) : all;
	int64_t start = 0;
	const auto finish = [&](int64_t end) {
		Part part;
		part.start = start;
		part.length = end - start;
		for (size_t m = 0; m < font.members.size(); m++) {
			// Without any font for a character, Godot looks for one in the system and needs a font to start from.
			if (now == 0 || m >= 64 || (now >> m & 1) != 0) {
				part.chain.push_back(at_size(font.members[m], font, size));
			}
		}
		out.push_back(part);
		start = end;
	};
	for (int64_t i = 1; font.ranged && i < length; i++) {
		const uint64_t mask = mask_of(text[i]);
		if (mask != now) {
			finish(i);
			now = mask;
		}
	}
	finish(length);
}

} // namespace godot
