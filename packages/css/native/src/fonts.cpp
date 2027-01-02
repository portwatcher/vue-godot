#include "fonts.h"

#include "system_fonts.h"

#ifdef IOS_ENABLED
#include "apple_outlines.h"
#endif

#ifdef ANDROID_ENABLED
#include "apk.h"
#include "file_pages.h"

#include <fcntl.h>
#endif

#include <godot_cpp/classes/file_access.hpp>
#include <godot_cpp/classes/os.hpp>

#include <algorithm>
#include <climits>
#include <functional>

namespace godot {

namespace {

[[maybe_unused]] constexpr const char *RESOURCES = "res://";
constexpr int METRICS_SIZE = 1000;
/// A power of two, so that Godot can draw it with every whole number of pixels. Not a large one: Godot also makes a picture
/// of each glyph at this size when it shapes.
constexpr int DENSE_SIZE = 16;
/// From this weight on, a font without a bold cut is drawn thicker.
using font_collection::BOLD;
/// Thickness that Godot adds to the outline of a glyph, as a part of the font size.
constexpr double EMBOLDEN = 0.6;
constexpr double SLANT = 0.25;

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

/// Symbols that the system draws as pictures.
bool is_picture(char32_t c) {
	return in(c, 0x2600, 0x27BF) || in(c, 0x1F000, 0x1FAFF);
}

/// Characters that show nothing themselves: spaces, marks of direction, joiners, variation selectors, tags and private ones.
bool is_joiner(char32_t c) {
	return c == 0xA0 || c == 0xAD || in(c, 0x2000, 0x200F) || in(c, 0x2028, 0x202F) || in(c, 0x205F, 0x206F) || c == 0xFEFF || in(c, 0xFE00, 0xFE0F) || in(c, 0xE000, 0xF8FF) || c >= 0xE0000;
}

/// Ideographs, kana and their punctuation. No font makes one of them out of other characters, so a font either has it or not.
bool is_whole(char32_t c) {
	return in(c, 0x3000, 0x3029) || in(c, 0x3030, 0x3096) || in(c, 0x309B, 0x30FF) || in(c, 0x3400, 0x4DBF) || in(c, 0x4E00, 0x9FFF) || in(c, 0xFF01, 0xFF9D);
}

/// Belongs to the letter before it, and has to come from the same font.
bool is_mark(char32_t c) {
	return in(c, 0x300, 0x36F) || c == 0x200C || c == 0x200D || in(c, 0x20D0, 0x20FF) || in(c, 0x302A, 0x302F) || c == 0x3099 || c == 0x309A || in(c, 0xFE00, 0xFE0F) || in(c, 0xFF9E, 0xFF9F) || in(c, 0xE0100, 0xE01EF);
}

/// Reads a big-endian number of a font file at a place. 0 behind the end.
using Reader = std::function<int64_t(int64_t at, int bytes)>;

constexpr int64_t COLLECTION = 0x74746366, OS2 = 0x4F532F32, FVAR = 0x66766172;
/// Tables with outlines: of TrueType, of PostScript, and of Apple.
constexpr int64_t GLYF = 0x676C7966, CFF = 0x43464620, CFF2 = 0x43464632, HVGL = 0x6876676C;

Reader reader_of(const PackedByteArray &data) {
	return [&data](int64_t at, int bytes) -> int64_t {
		if (at < 0 || at + bytes > data.size()) {
			return 0;
		}
		int64_t out = 0;
		for (int i = 0; i < bytes; i++) {
			out = out << 8 | data[at + i];
		}
		return out;
	};
}

/// Where a table of a face starts, or 0.
int64_t table_in(const Reader &number, int64_t face, int64_t table) {
	const int64_t start = number(0, 4) == COLLECTION ? number(12 + 4 * face, 4) : 0;
	const int64_t tables = number(start + 4, 2);
	for (int64_t i = 0; i < tables; i++) {
		const int64_t entry = start + 12 + 16 * i;
		if (number(entry, 4) == table) {
			return number(entry + 8, 4);
		}
	}
	return 0;
}

/// The weight that a font file says it has: `usWeightClass` in its `OS/2` table. Godot asks the names and the style bits, and
/// gives 400 for bold files that have neither, such as the Japanese ones of macOS. 0 when there is no such table.
int weight_in(const Reader &number, int64_t face) {
	const int64_t table = table_in(number, face, OS2);
	return table > 0 ? int(number(table + 4, 2)) : 0;
}

/// Whether something is true for every face of a file. Reads some bytes, not the whole file.
bool every_face(const String &path, const std::function<bool(const Reader &number, int64_t face)> &is) {
	const Ref<FileAccess> file = FileAccess::open(path, FileAccess::READ);
	if (file.is_null()) {
		return false;
	}
	const Reader number = [&file](int64_t at, int bytes) -> int64_t {
		file->seek(at);
		const PackedByteArray data = file->get_buffer(bytes);
		return data.size() == bytes ? reader_of(data)(0, bytes) : 0;
	};
	const int64_t faces = number(0, 4) == COLLECTION ? number(8, 4) : 1;
	for (int64_t i = 0; i < faces; i++) {
		if (!is(number, i)) {
			return false;
		}
	}
	return true;
}

/// Whether every face of a file says that it is not bold.
bool is_light(const String &path) {
	return every_face(path, [](const Reader &number, int64_t face) {
		const int weight = weight_in(number, face);
		return weight > 0 && weight < BOLD && table_in(number, face, FVAR) == 0;
	});
}

/// Whether the outlines are only in the format of Apple, which Godot cannot read. PingFang of a new Mac with macOS 15 or 26 is such a file.
bool is_apple_only(const String &path) {
	return every_face(path, [](const Reader &number, int64_t face) {
		return table_in(number, face, HVGL) > 0 && table_in(number, face, GLYF) == 0 && table_in(number, face, CFF) == 0 && table_in(number, face, CFF2) == 0;
	});
}

struct Script {
	/// Name of the script for the system, the suffix of the fonts that hold several languages in one file, and the
	/// fonts of macOS and iOS, and of Windows.
	const char *code;
	const char *suffix;
	const char *apple;
	const char *windows;
	/// The font of macOS where Godot cannot read the first one. Every Mac has it, and no iPhone.
	const char *mac_spare = nullptr;

	/// The fonts that this system always has for the script, best first. Empty where the system has to be asked for each letter.
	PackedStringArray fonts() const {
		const String system = OS::get_singleton()->get_name();
		PackedStringArray out;
		if (system == "macOS" || system == "iOS") {
			out.push_back(apple);
			if (mac_spare != nullptr) {
				out.push_back(mac_spare);
			}
		} else if (system == "Windows") {
			out.push_back(windows);
		}
		return out;
	}
};

/// The language of the text decides, then its letters, then the language of the device.
Script script_of(const String &language, char32_t sample) {
	const Script japanese = { "Jpan", " jp", "Hiragino Sans", "Yu Gothic" }, korean = { "Kore", " kr", "Apple SD Gothic Neo", "Malgun Gothic" };
	const auto known = [&](const String &tag, Script &out) {
		const String l = tag.to_lower().replace("_", "-");
		if (l.begins_with("ja")) {
			out = japanese;
		} else if (l.begins_with("ko")) {
			out = korean;
		} else if (l.begins_with("zh")) {
			if (l.contains("hk")) {
				out = { "Hant", " hk", "PingFang HK", "Microsoft JhengHei", "Heiti TC" };
			} else if (l.contains("hant") || l.contains("tw") || l.contains("mo")) {
				out = { "Hant", " tc", "PingFang TC", "Microsoft JhengHei", "Heiti TC" };
			} else {
				out = { "Hans", " sc", "PingFang SC", "Microsoft YaHei", "Hiragino Sans GB" };
			}
		} else {
			return false;
		}
		return true;
	};
	Script out = { "Hans", " sc", "PingFang SC", "Microsoft YaHei", "Hiragino Sans GB" };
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
PackedStringArray files_for(const String &kind, char32_t sample, const String &language, const Script &script, int weight, bool italic) {
	PackedStringArray found = system_fonts::paths_for_text(kind, String::chr(sample), language, script.code, weight, italic);
	// Android names a script only for Chinese, so it does not find the sans-serif file for Japanese and Korean. That file
	// holds all of these languages.
	found.append_array(system_fonts::paths_for_text(kind, String::chr(sample), "zh_Hans", "Hans", weight, italic));
	for (int64_t i = 0; i < found.size(); i++) {
		found.set(i, found[i].get_slice("::", 0));
	}
	return found;
}

/// Reads any part of a file. The file stays open for as long as this is used.
font_collection::Read parts_of(FILE *file) {
	return [file](uint64_t at, uint8_t *into, size_t size) {
		return std::fseek(file, long(at), SEEK_SET) == 0 && std::fread(into, 1, size, file) == size;
	};
}

long size_of(FILE *file) {
	return std::fseek(file, 0, SEEK_END) == 0 ? std::ftell(file) : 0;
}

PackedByteArray bytes_of(const std::vector<uint8_t> &data) {
	PackedByteArray out;
	out.resize(int64_t(data.size()));
	std::copy(data.begin(), data.end(), out.ptrw());
	return out;
}

#ifdef IOS_ENABLED
/// Where the fonts of `apple_outlines` stay. iOS can empty it when the device has no room.
std::string written_folder() {
	return OS::get_singleton()->get_cache_dir().path_join("vuegodot_css").utf8().get_data();
}
#endif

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
	for (const KeyValue<String, RID> &entry : cuts) {
		ts->free_rid(entry.value);
	}
}

void Fonts::add_face(const String &family, const PackedByteArray &data, const String &ranges) {
	Face face;
	face.family = family.to_lower();
	face.data = data;
	face.ranges = parse_ranges(ranges);
	faces.push_back(face);
}

void Fonts::add_face_at(const String &family, const String &path, const String &ranges) {
	add_face(family, PackedByteArray(), ranges);
	faces.back().path = path;
}

bool Fonts::Face::covers(char32_t c) const {
	return ranges.empty() || std::any_of(ranges.begin(), ranges.end(), [c](const auto &range) { return in(c, range.first, range.second); });
}

#ifdef ANDROID_ENABLED
/// Memory that gets the pages of a file can never go back to an allocator, see `file_pages::put`.
static void keep(const PackedByteArray &data) {
	memnew(PackedByteArray(data));
}

/// The pages of a system font file. The one for Chinese, Japanese and Korean has 32 MB, and the other apps use the same pages.
/// The memory for so large an array ends at the end of a page, so some more bytes move its start to the start of a page.
static PackedByteArray pages_of(int file, int64_t size) {
	PackedByteArray data;
	data.resize(size);
	if (const int64_t shift = int64_t(file_pages::shift_of(data.ptr())); shift != 0) {
		data = PackedByteArray();
		data.resize(size + shift);
		std::fill_n(data.ptrw() + size, shift, uint8_t(0));
	}
	if (file_pages::shift_of(data.ptr()) != 0) {
		return PackedByteArray();
	}
	const bool done = file_pages::put(file, 0, size_t(size), data.ptrw());
	// Also after a failure, which can leave a hole in the memory.
	keep(data);
	return done ? data : PackedByteArray();
}

/// The pages of a font in the package of the app, where a file can begin at any place in a page. The array has the start of
/// the font, some empty bytes, and then the whole font.
static PackedByteArray pages_of_resource(int package, const String &path, int64_t least) {
	const std::optional<apk::Place> place = apk::stored(package, std::string("assets/") + path.trim_prefix(RESOURCES).utf8().get_data());
	if (!place || int64_t(place->size) < least) {
		return PackedByteArray();
	}
	const size_t start = file_pages::font_start(package, place->offset, 0).size();
	const size_t page = file_pages::page_size();
	PackedByteArray data;
	data.resize(int64_t(start + page + place->size));
	uint8_t *memory = data.ptrw();
	const size_t at = start + (place->offset % page + page - file_pages::shift_of(memory + start)) % page;
	const bool done = start > 0 && file_pages::put(package, place->offset, place->size, memory + at);
	keep(data);
	// An update of the app can have another font at this path. The start of a font has the checksums of all its parts.
	const Ref<FileAccess> file = FileAccess::open(path, FileAccess::READ);
	if (!done || file.is_null() || file->get_length() != place->size || file->get_buffer(int64_t(start)) != data.slice(int64_t(at), int64_t(at + start))) {
		return PackedByteArray();
	}
	const std::vector<uint8_t> head = file_pages::font_start(package, place->offset, at);
	std::fill(std::copy(head.begin(), head.end(), memory), memory + at, uint8_t(0));
	std::fill(memory + at + place->size, memory + data.size(), uint8_t(0));
	return data;
}

/// A large font without a copy in memory. Empty where that is not possible.
static PackedByteArray mapped(const String &path) {
	static HashMap<String, PackedByteArray> &known = *memnew((HashMap<String, PackedByteArray>));
	if (const PackedByteArray *data = known.getptr(path)) {
		return *data;
	}
	constexpr int64_t LARGE = 1 << 20;
	const bool packed = path.begins_with(RESOURCES);
	static const std::string package = apk::own_package();
	const int file = ::open(packed ? package.c_str() : path.utf8().get_data(), O_RDONLY | O_CLOEXEC);
	PackedByteArray data;
	if (file >= 0) {
		const int64_t size = packed ? 0 : int64_t(lseek(file, 0, SEEK_END));
		if (packed) {
			data = pages_of_resource(file, path, LARGE);
		} else if (size >= LARGE) {
			data = pages_of(file, size);
		}
		close(file);
	}
	known[path] = data;
	return data;
}
#endif

static PackedByteArray bytes_at(const String &path) {
#ifdef ANDROID_ENABLED
	if (const PackedByteArray data = mapped(path); !data.is_empty()) {
		return data;
	}
#endif
	return FileAccess::get_file_as_bytes(path);
}

const PackedByteArray &Fonts::data_of(int face) {
	Face &wanted = faces[size_t(face)];
	if (wanted.data.is_empty() && !wanted.path.is_empty()) {
		const auto same = std::find_if(faces.begin(), faces.end(), [&](const Face &other) { return other.path == wanted.path && !other.data.is_empty(); });
		wanted.data = same == faces.end() ? bytes_at(wanted.path) : same->data;
		if (wanted.data.is_empty()) {
			ERR_PRINT(vformat("CssSurface: cannot read the font file %s.", wanted.path));
		}
	}
	return wanted.data;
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
	ts->font_set_allow_system_fallback(font, !refuses);
	// Glyphs have the pixels of the screen. Sizes and advances stay in CSS pixels.
	ts->font_set_oversampling(font, pixel_ratio);
	Dictionary axes;
	axes[ts->name_to_tag("wght")] = weight;
	if (optical_size > 0.0f) {
		axes[ts->name_to_tag("opsz")] = optical_size;
	}
	ts->font_set_variation_coordinates(font, axes);
	if (italic) {
		// The slant of Chrome for a font without an italic cut. Godot wants this matrix by rows.
		ts->font_set_transform(font, Transform2D(1.0, SLANT, 0.0, 1.0, 0.0, 0.0));
	}
	return font;
}

/// A font object for a file of the application.
RID Fonts::cut_of(int face, int weight, bool italic, int twice_size) {
	const String key = vformat("%d/%d/%d/%d", face, weight, int(italic), twice_size);
	const RID *known = cuts.getptr(key);
	return known ? *known : cuts.insert(key, cut(data_of(face), weight, italic, float(twice_size) / 2.0f))->value;
}

/// Reads and opens the file of a member when the first text needs it. A file for Chinese can take tenths of a second.
const RID &Fonts::opened(Member &member, const Font &font) {
	if (member.rid.is_valid()) {
		return member.rid;
	}
	member.rid = cut_of(member.face, font.weight, font.italic);
	const Variant axis = ts->font_supported_variation_list(member.rid).get(ts->name_to_tag("opsz"), Variant());
	if (axis.get_type() == Variant::VECTOR3I) {
		const Vector3i ends = axis;
		member.optical = Vector2i(ends.x, ends.y);
	}
	return member.rid;
}

/// `font-optical-sizing: auto`: the axis follows the font size in CSS pixels. Moving sizes take steps of half a pixel.
RID Fonts::at_size(Member &member, const Font &font, float size) {
	const RID &rid = opened(member, font);
	if (member.optical == Vector2i()) {
		return rid;
	}
	return cut_of(member.face, font.weight, font.italic, int(std::lround(std::clamp(size, float(member.optical.x), float(member.optical.y)) * 2.0f)));
}

void Fonts::set_pixel_ratio(float ratio) {
	set_drawing(false);
	pixel_ratio = ratio;
	// Godot forgets the glyphs when this changes.
	expected.clear();
	missing.clear();
	for (const KeyValue<String, RID> &entry : cuts) {
		ts->font_set_oversampling(entry.value, ratio);
	}
}

Fonts::Cut Fonts::cut_for(float size) const {
	if (is_dense()) {
		const int drawn = dense_pixels(size / DENSE_SIZE);
		return { DENSE_SIZE, drawn == DENSE_SIZE ? 0 : drawn, true };
	}
	const int whole = MAX(1, int(std::lround(size)));
	return { whole, pixel_ratio == 1.0f ? whole : 0, false };
}

int Fonts::dense_pixels(float scale) const {
	// Godot takes no less than a tenth of the size.
	return MAX(DENSE_SIZE / 10 + 1, int(std::lround(scale * DENSE_SIZE * pixel_ratio)));
}

float Fonts::density(float scale) const {
	const int drawn = dense_pixels(scale);
	// Without any scale Godot rounds the places of the letters. This is the next scale that it knows.
	return drawn == DENSE_SIZE ? 65.0f / 64.0f : float(drawn) / DENSE_SIZE;
}

void Fonts::expect(const Part &part, const String &text, const Cut &cut) {
	if (part.chain.is_empty() || cut.drawn == 0) {
		return;
	}
	const uint64_t list = uint64_t(RID(part.chain[0]).get_id()) * 0x9E3779B97F4A7C15ull ^ uint64_t(part.chain.size()) << 32 ^ uint64_t(cut.drawn);
	HashSet<char32_t> *known = expected.getptr(list);
	if (known == nullptr) {
		known = &expected.insert(list, HashSet<char32_t>())->value;
	}
	for (int64_t i = part.start; i < part.start + part.length; i++) {
		const char32_t c = text[i];
		if (c <= ' ' || known->has(c)) {
			continue;
		}
		known->insert(c);
		for (int64_t f = 0; f < part.chain.size(); f++) {
			const RID font = part.chain[f];
			if (ts->font_has_char(font, c)) {
				missing.push_back({ font, cut.drawn, ts->font_get_glyph_index(font, cut.shaped, c, 0) });
				break;
			}
		}
	}
}

void Fonts::prepare() {
	for (const Glyph &glyph : missing) {
		// Without a scale Godot draws a glyph at one of four places inside of a pixel, given by these bits.
		for (int64_t place = 0; place < (is_dense() ? 1 : 4); place++) {
			ts->font_get_glyph_texture_idx(glyph.font, Vector2i(glyph.pixels, 0), glyph.index | place << 27);
		}
	}
	missing.clear();
}

void Fonts::set_drawing(bool now) {
	if (drawing == now || !is_dense()) {
		return;
	}
	drawing = now;
	for (const KeyValue<String, RID> &entry : cuts) {
		ts->font_set_subpixel_positioning(entry.value, now ? TextServer::SUBPIXEL_POSITIONING_DISABLED : TextServer::SUBPIXEL_POSITIONING_ONE_QUARTER);
	}
}

bool Fonts::needs_writing(const String &path) {
#ifdef IOS_ENABLED
	if (const bool *known = unwritten.getptr(path)) {
		return *known;
	}
	// The file is in a folder of the system that an app does not have to be able to read.
	const bool out = path.get_file().to_lower().begins_with("pingfang") && (!FileAccess::file_exists(path) || is_apple_only(path));
	return unwritten.insert(path, out)->value;
#else
	return false;
#endif
}

/// Whether Godot can read a font file, as far as its list of tables tells. Asks each file once.
bool Fonts::can_read(const String &path) {
	if (const bool *known = readable.getptr(path)) {
		return *known;
	}
	if (needs_writing(path)) {
		readable.insert(path, true);
		stop_fallback();
		return true;
	}
	if (is_apple_only(path)) {
		refuse(path);
		return false;
	}
	readable.insert(path, true);
	return true;
}

/// Never opens this file again.
void Fonts::refuse(const String &path) {
	readable.insert(path, false);
	stop_fallback();
}

void Fonts::stop_fallback() {
	if (refuses) {
		return;
	}
	refuses = true;
	// For a letter that no font has, Godot would read the file by itself, and print errors for each text.
	for (const KeyValue<String, RID> &entry : cuts) {
		ts->font_set_allow_system_fallback(entry.value, false);
	}
}

/// The first of these fonts that Godot can read. Its name comes in small letters.
Fonts::Named Fonts::first_of(const PackedStringArray &names, int weight, bool italic) {
	for (int64_t i = 0; i < names.size(); i++) {
		const String path = system_fonts::path_of(names[i], weight, italic);
		if (!path.is_empty() && can_read(path)) {
			return { path, names[i].to_lower() };
		}
	}
	return {};
}

/// Which bytes of a file have the face that `open_system` will take.
Fonts::Source Fonts::source_of(const String &path, const String &name, int weight) {
#ifdef IOS_ENABLED
	if (needs_writing(path)) {
		// The name is the one of a font, or only the ending of its language.
		const String suffix = name.substr(name.rfind(" "));
		Source out;
		out.written = "pingfang";
		out.written += suffix == " tc" || suffix == " hk" ? suffix.utf8().get_data() : " sc";
		out.key = vformat("%s#%s/%d", path, out.written.c_str(), apple_outlines::weight_of_cut(weight));
		return out;
	}
#endif
	if (!collections.has(path)) {
		std::shared_ptr<const font_collection::Collection> known;
		if (FILE *file = std::fopen(path.utf8().get_data(), "rb")) {
			const long size = size_of(file);
			if (std::optional<font_collection::Collection> found = font_collection::Collection::open(parts_of(file), uint64_t(MAX(size, 0L)))) {
				known = std::make_shared<const font_collection::Collection>(std::move(*found));
			}
			std::fclose(file);
		}
		collections[path] = known;
	}
	Source out;
	out.key = path;
	if (const auto &collection = collections[path]) {
		const std::string wanted = name.utf8().get_data();
		const int face = collection->best(wanted, weight);
		out.part = collection->part_with(face);
		if (out.part.size > 0) {
			out.cost = collection->cost(face, wanted, weight);
			out.key += vformat("#%d", out.part.first);
		}
	}
	return out;
}

/// To read a large font takes longer than all the rest of a first layout.
void Fonts::read_ahead(const String &path, const String &name, int weight) {
	const Source source = source_of(path, name, weight);
#ifdef ANDROID_ENABLED
	if (source.part.size == 0 && !files.has(source.key)) {
		if (const PackedByteArray data = mapped(path); !data.is_empty()) {
			files[source.key] = data;
			return;
		}
	}
#endif
	const bool known = files.has(source.key) || std::any_of(readings.begin(), readings.end(), [&](const auto &reading) { return reading->key == source.key; });
#ifdef IOS_ENABLED
	if (!known && !source.written.empty()) {
		readings.push_back(std::make_unique<Reading>());
		Reading *reading = readings.back().get();
		reading->key = source.key;
		reading->thread = std::thread([reading, family = source.written, weight, folder = written_folder()] {
			reading->written = apple_outlines::truetype(family, weight, folder);
		});
		return;
	}
#endif
	FILE *file = known ? nullptr : std::fopen(path.utf8().get_data(), "rb");
	if (file == nullptr) {
		return;
	}
	const long size = source.part.size > 0 ? long(source.part.size) : size_of(file);
	if (size <= 0) {
		std::fclose(file);
		return;
	}
	readings.push_back(std::make_unique<Reading>());
	Reading *reading = readings.back().get();
	reading->key = source.key;
	reading->part = source.part;
	reading->file = file;
	reading->data.resize(size);
	// The thread sees only this memory and the file, and nothing of Godot.
	uint8_t *into = reading->data.ptrw();
	reading->thread = std::thread([reading, into, size] {
		const font_collection::Read read = parts_of(reading->file);
		reading->complete = reading->part.size > 0 ? reading->part.fill(read, into) : read(0, into, size_t(size));
		std::fclose(reading->file);
	});
}

const PackedByteArray &Fonts::contents(const String &path, const Source &source, int weight) {
	for (size_t i = 0; i < readings.size(); i++) {
		if (readings[i]->key == source.key) {
			readings[i]->thread.join();
			if (readings[i]->complete) {
				files[source.key] = readings[i]->data;
			} else if (!readings[i]->written.empty()) {
				files[source.key] = bytes_of(readings[i]->written);
			}
			readings.erase(readings.begin() + int64_t(i));
			break;
		}
	}
	if (!files.has(source.key)) {
		PackedByteArray data;
#ifdef IOS_ENABLED
		if (!source.written.empty()) {
			data = bytes_of(apple_outlines::truetype(source.written, weight, written_folder()));
		} else
#endif
		if (source.part.size == 0) {
			data = bytes_at(path);
		} else if (FILE *file = std::fopen(path.utf8().get_data(), "rb")) {
			data.resize(source.part.size);
			if (!source.part.fill(parts_of(file), data.ptrw())) {
				data.clear();
			}
			std::fclose(file);
		}
		files[source.key] = data;
	}
	return files[source.key];
}

void Fonts::warm(const PackedStringArray &languages) {
	// Also makes Godot load its line break rules.
	check_line_breaks();
	for (int64_t i = 0; i < languages.size(); i++) {
		const String language = languages[i].strip_edges();
		const Script script = script_of(language, 0);
		const String code = script.code;
		if (code == "Jpan" && !faces.empty()) {
			// Japanese pages often have `line-break: strict`, which is a file of its own.
			load_line_breaks(language);
			load_line_breaks(language + String("-u-lb-strict"));
		}
		const char32_t sample = code == "Jpan" ? U'あ' : (code == "Kore" ? U'한' : U'永');
		for (const int weight : { 400, 700 }) {
			// The same choice as in `add_system`.
			if (const PackedStringArray names = script.fonts(); !names.is_empty()) {
				if (const Named named = first_of(names, weight, false); !named.path.is_empty()) {
					read_ahead(named.path, named.name, weight);
				}
				continue;
			}
			const PackedStringArray found = files_for("sans-serif", sample, language, script, weight, false);
			for (int64_t f = 0; f < found.size(); f++) {
				if (!is_serif(found[f]) && can_read(found[f])) {
					read_ahead(found[f], script.suffix, weight);
					break;
				}
			}
		}
	}
}

/// Opens the face of a font file that fits best. `name` ends in the wanted language, or is the whole name of the font.
RID Fonts::open_system(const String &path, const String &name, const Font &font, char32_t sample) {
	const String key = vformat("%s/%s/%d/%d", path, name, font.weight, int(font.italic));
	const RID *known = cuts.getptr(key);
	if (known == nullptr) {
		known = stand_ins.getptr(key);
	}
	if (known != nullptr) {
		return ts->font_has_char(*known, sample) ? *known : RID();
	}
	if (!can_read(path)) {
		return RID();
	}
	if (font.weight >= BOLD && font.weight < 700 && !is_picture(sample) && is_light(path)) {
		// macOS gives a medium cut for 600, where browsers take the next one that is bold.
		const String bolder = system_fonts::path_of(name, 700, font.italic);
		if (!bolder.is_empty() && bolder != path) {
			Font next = font;
			next.weight = 700;
			const RID found = open_system(bolder, name, next, sample);
			if (found.is_valid()) {
				stand_ins.insert(key, found);
				return found;
			}
		}
	}
	const Source source = source_of(path, name, font.weight);
	const auto open_whole = [&]() {
		files.erase(source.key);
		collections[path] = nullptr;
		return open_system(path, name, font, sample);
	};
	const PackedByteArray data = contents(path, source, font.weight);
	if (data.is_empty()) {
		return source.part.size > 0 ? open_whole() : RID();
	}
	const RID rid = cut(data, font.weight, font.italic);
	if (ts->font_get_name(rid).is_empty() && !ts->font_has_char(rid, sample)) {
		// Not a font for Godot, whatever the list of tables says. It prints an error for each question about such a file.
		ts->free_rid(rid);
		if (source.part.size > 0) {
			return open_whole();
		}
		files.erase(source.key);
		refuse(path);
		return RID();
	}
	const auto weight_of = [&](int64_t face) -> int64_t {
		const int written = weight_in(reader_of(data), face);
		return written > 0 ? written : ts->font_get_weight(rid);
	};
	int64_t best = -1;
	int64_t best_cost = LLONG_MAX;
	for (int64_t i = 0; i < ts->font_get_face_count(rid); i++) {
		ts->font_set_face_index(rid, i);
		const bool named = ts->font_get_name(rid).to_lower().ends_with(name);
		const int64_t cost = font_collection::cost_of(named, int(weight_of(i)), font.weight);
		if (cost < best_cost) {
			best = i;
			best_cost = cost;
		}
	}
	if (source.part.size > 0 && best_cost != source.cost) {
		// Godot cannot read the part, or tells other names than the ones that chose it.
		ts->free_rid(rid);
		return open_whole();
	}
	if (best < 0) {
		ts->free_rid(rid);
		return RID();
	}
	ts->font_set_face_index(rid, best);
	const bool axis = ts->font_supported_variation_list(rid).has(ts->name_to_tag("wght"));
	if (!axis && font.weight >= BOLD && weight_of(best) < BOLD && !is_picture(sample)) {
		ts->font_set_embolden(rid, EMBOLDEN);
	}
	weights.insert(rid, axis ? font.weight : int(weight_of(best)));
	cuts.insert(key, rid);
	return ts->font_has_char(rid, sample) ? rid : RID();
}

Fonts::Look Fonts::look_of(const RID &font) const {
	const int *system = weights.getptr(font);
	const int weight = system != nullptr ? *system : int(ts->font_get_variation_coordinates(font).get(ts->name_to_tag("wght"), 0));
	return { ts->font_get_name(font), weight, ts->font_get_embolden(font) > 0.0 };
}

/// A font of the device by its name, or one with letters of the same width.
RID Fonts::open_named(const String &family, const Font &font) {
	OS *os = OS::get_singleton();
	String name = family;
	if (family == "monospace") {
		name = os->get_name() == "macOS" || os->get_name() == "iOS" ? "menlo" : "monospace";
	}
	const String path = system_fonts::path_of(name, font.weight, font.italic);
	if (path.is_empty()) {
		return RID();
	}
	const RID rid = open_system(path, name, font, U'a');
	// The system can answer with another font.
	if (rid.is_valid() && family != "monospace" && ts->font_get_name(rid).to_lower() != name) {
		return RID();
	}
	return rid;
}

/// Exported games break lines only at spaces unless they carry the line-breaking data of Godot.
void Fonts::check_line_breaks() {
	if (checked_breaks || faces.empty()) {
		return;
	}
	checked_breaks = true;
	if (!load_line_breaks("")) {
		WARN_PRINT("CssSurface: Chinese, Japanese and other text without spaces cannot wrap. Turn on the project setting internationalization/locale/include_text_server_data.");
	}
}

bool Fonts::load_line_breaks(const String &language) {
	// A font of its own: one of the page would make Godot read a system font of up to 80 MB for these letters.
	const RID font = ts->create_font();
	ts->font_set_data(font, data_of(0));
	ts->font_set_allow_system_fallback(font, false);
	const RID probe = ts->create_shaped_text();
	TypedArray<RID> chain;
	chain.push_back(font);
	ts->shaped_text_add_string(probe, String::utf8("字字"), chain, 16, Dictionary(), language);
	const bool breaks = ts->shaped_text_get_line_breaks(probe, 0.01, 0, TextServer::BREAK_MANDATORY | TextServer::BREAK_WORD_BOUND).size() >= 4;
	ts->free_rid(probe);
	ts->free_rid(font);
	return breaks;
}

/// Adds the first system font of the family list that has the letter, or else the one for the language.
void Fonts::add_system(Font &font, char32_t sample) {
	check_line_breaks();
	// The letter is one that the font must have.
	const auto add = [&](const String &path, const String &name, char32_t letter) {
		const RID rid = path.is_empty() ? RID() : open_system(path, name, font, letter);
		if (rid.is_valid() && std::none_of(font.members.begin(), font.members.end(), [&](const Member &member) { return member.rid == rid; })) {
			Member member;
			member.rid = rid;
			font.members.push_back(member);
		}
		return rid.is_valid();
	};
	const auto add_font_of = [&](const Script &script, char32_t letter) {
		const Named named = first_of(script.fonts(), font.weight, font.italic);
		return add(named.path, named.name, letter);
	};
	// The system names one font for a letter. Where Godot cannot read that one, a font of another language can have the letter.
	const auto add_other = [&]() {
		for (const char *language : { "zh-Hans", "zh-Hant", "ja", "ko" }) {
			if (!refuses || add_font_of(script_of(language, 0), sample)) {
				return;
			}
		}
	};
	for (int64_t i = 0; i < font.families.size(); i++) {
		const String &family = font.families[i];
		const bool own = std::any_of(faces.begin(), faces.end(), [&](const Face &face) { return face.family == family; });
		if (!own && !is_generic(family) && add(system_fonts::path_of(family, font.weight, font.italic), family, sample)) {
			return;
		}
	}
	const bool serif = font.families.has("serif") || font.families.has("ui-serif");
	const char *kind = serif ? "serif" : "sans-serif";
	if (!is_east_asian(sample)) {
		// Symbols, emoji and other scripts. Godot would find them too, but it reads the file again for every weight.
		const PackedStringArray found = system_fonts::paths_for_text(kind, String::chr(sample), font.language, "", font.weight, font.italic);
		for (int64_t i = 0; i < found.size(); i++) {
			if (add(found[i].get_slice("::", 0), String(), sample)) {
				return;
			}
		}
		add_other();
		return;
	}
	const Script script = script_of(font.language, sample);
#ifdef WINDOWS_ENABLED
	// Asked for one letter of a text without a language, Windows names a Japanese font for 源 and one for traditional Chinese
	// for 资, with other weights. So the font of the language or of the device comes first, whatever the first letter was.
	if (!font.complete) {
		font.complete = true;
		if (add_font_of(script_of(font.language, 0), U'一') && ts->font_has_char(font.members.back().rid, sample)) {
			return;
		}
	}
	for (const Script &other : { script, script_of("zh-Hans", 0), script_of("zh-Hant", 0) }) {
		if (add_font_of(other, sample)) {
			return;
		}
	}
#else
	if (add_font_of(script, sample)) {
		return;
	}
#endif
	const PackedStringArray found = files_for(kind, sample, font.language, script, font.weight, font.italic);
	// The style that was asked for first. A serif font is better than an empty box.
	for (const bool wanted : { true, false }) {
		for (int64_t i = 0; i < found.size(); i++) {
			if (is_serif(found[i]) == (serif == wanted) && add(found[i], script.suffix, sample)) {
				return;
			}
		}
	}
	add_other();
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
		size_t first = font.members.size();
		const auto add_face = [&font](size_t face) {
			Member member;
			member.face = int(face);
			font.members.push_back(member);
		};
		for (size_t face = 0; face < faces.size(); face++) {
			if (faces[face].family == name) {
				add_face(face);
				font.ranged = font.ranged || !faces[face].ranges.empty();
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
			add_face(0);
		}
		// A family in several files: the one with the basic letters is the one that most text needs.
		for (size_t m = first; m < font.members.size(); m++) {
			if (has(font.members[m], font, 'a')) {
				std::rotate(font.members.begin() + int64_t(first), font.members.begin() + int64_t(m), font.members.begin() + int64_t(m) + 1);
				first++;
			}
		}
	}
	if (font.members.empty() && !faces.empty()) {
		Member member;
		member.face = 0;
		font.members.push_back(member);
	}
	if (font.members.empty()) {
		ERR_PRINT("CssSurface: call add_font() before the first layout.");
	} else {
		const RID &rid = opened(font.members[0], font);
		font.ascent = float(ts->font_get_ascent(rid, METRICS_SIZE)) / METRICS_SIZE;
		font.descent = float(ts->font_get_descent(rid, METRICS_SIZE)) / METRICS_SIZE;
	}
	fonts.push_back(font);
	return uint32_t(fonts.size() - 1);
}

/// Cuts the text where other fonts may take part, so that a file only gives the characters of its `unicode-range`.
void Fonts::split(uint32_t id, float size, const String &text, std::vector<Part> &out) {
	Font &font = fonts[id];
	const int64_t length = text.length();
	/// The first member with the character, or the number of members.
	const auto find = [&](char32_t c) {
		size_t m = 0;
		while (m < font.members.size() && !has(font.members[m], font, c)) {
			m++;
		}
		return m;
	};
	// The member that the shaping starts with. Godot shapes a text once for each font that has none of its letters, and
	// most lists begin with a Latin font.
	uint8_t first = 0;
	bool starts_later = false;
	std::vector<uint8_t> starts;
	for (int64_t i = 0; i < length; i++) {
		const char32_t c = text[i];
		if (c < 0x80) {
			first = 0;
		} else if (!is_mark(c)) {
			const uint8_t *known = font.seen.getptr(c);
			if (known == nullptr && !is_joiner(c)) {
				size_t place = find(c);
				if (place == font.members.size()) {
					add_system(font, c);
					place = find(c);
				}
				known = &font.seen.insert(c, is_whole(c) && place < MIN(font.members.size(), size_t(64)) ? uint8_t(place) : 0)->value;
			}
			first = known == nullptr ? 0 : *known;
		} else if (!is_joiner(c) && !font.seen.has(c)) {
			if (find(c) == font.members.size()) {
				add_system(font, c);
			}
			font.seen.insert(c, 0);
		}
		if (first != 0 && !starts_later) {
			starts_later = true;
			starts.assign(size_t(length), 0);
		}
		if (starts_later) {
			starts[size_t(i)] = first;
		}
	}
	const uint64_t all = font.members.size() >= 64 ? UINT64_MAX : (uint64_t(1) << font.members.size()) - 1;
	const auto mask_of = [&](int64_t i) {
		uint64_t mask = all;
		for (size_t m = 0; font.ranged && m < MIN(font.members.size(), size_t(64)); m++) {
			if (!may_have(font.members[m], text[i])) {
				mask &= ~(uint64_t(1) << m);
			}
		}
		return starts_later ? mask & (UINT64_MAX << starts[size_t(i)]) : mask;
	};
	uint64_t now = length > 0 ? mask_of(0) : all;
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
	for (int64_t i = 1; (font.ranged || starts_later) && i < length; i++) {
		const uint64_t mask = mask_of(i);
		if (mask != now) {
			finish(i);
			now = mask;
		}
	}
	finish(length);
}

} // namespace godot
