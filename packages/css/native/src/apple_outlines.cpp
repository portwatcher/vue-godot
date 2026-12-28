#include "apple_outlines.h"

#include "core_foundation.h"

#include <CoreGraphics/CoreGraphics.h>
#include <CoreText/CoreText.h>

#include <algorithm>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <filesystem>
#include <fstream>
#include <iterator>
#include <map>
#include <unordered_map>
#include <utility>

namespace apple_outlines {

namespace {

using core_foundation::Owned;

using Bytes = std::vector<uint8_t>;

/// Part of the name of a kept file. Change it when the files change.
constexpr const char *FORMAT = "2";

constexpr uint32_t CMAP = 'cmap', GLYF = 'glyf', HEAD = 'head', HHEA = 'hhea', HMTX = 'hmtx', LOCA = 'loca', MAXP = 'maxp', NAME = 'name', OS2 = 'OS/2', POST = 'post';
/// A flag of a point in `glyf`.
constexpr uint8_t ON_CURVE = 1, SHORT_X = 2, SHORT_Y = 4, REPEATS = 8, SAME_X = 16, SAME_Y = 32;
/// How far a point may move, in units of the font: of 1000 for the font size.
constexpr double TOLERANCE = 0.6;

struct Cut {
	int weight;
	const char *style;
};
constexpr Cut CUTS[] = { { 100, "Ultralight" }, { 200, "Thin" }, { 300, "Light" }, { 400, "Regular" }, { 500, "Medium" }, { 600, "Semibold" } };

const Cut &cut_for(int wanted) {
	// A bold cut does not stand in for one that is not bold.
	const int limit = wanted < 600 ? 500 : 600;
	return CUTS[std::clamp((std::min(wanted, limit) + 50) / 100, 1, 6) - 1];
}

void put(Bytes &out, uint32_t value, int bytes) {
	for (int i = bytes - 1; i >= 0; i--) {
		out.push_back(uint8_t(value >> (8 * i)));
	}
}

void put_at(Bytes &out, size_t at, uint32_t value, int bytes) {
	for (int i = 0; i < bytes && at + size_t(i) < out.size(); i++) {
		out[at + size_t(i)] = uint8_t(value >> (8 * (bytes - 1 - i)));
	}
}

struct Point {
	double x = 0.0;
	double y = 0.0;
	bool on = true;
};

double distance_to_line(const Point &p, const Point &a, const Point &b) {
	const double dx = b.x - a.x, dy = b.y - a.y, length = std::hypot(dx, dy);
	return length == 0.0 ? std::hypot(p.x - a.x, p.y - a.y) : std::abs((p.x - a.x) * dy - (p.y - a.y) * dx) / length;
}

/// Whether `p` lies between `a` and `b` and close to their line.
bool is_between(const Point &p, const Point &a, const Point &b) {
	const double along = (p.x - a.x) * (b.x - a.x) + (p.y - a.y) * (b.y - a.y);
	return along >= 0.0 && along <= std::pow(b.x - a.x, 2) + std::pow(b.y - a.y, 2) && distance_to_line(p, a, b) < TOLERANCE;
}

/// The outline of one glyph with the curves of TrueType: a line of points for each closed contour.
class Outline {
	std::vector<std::vector<Point>> contours;

	static Point point_of(const CGPoint &p, bool on) { return { double(p.x), double(p.y), on }; }

	void add(const CGPathElement &element) {
		if (element.type == kCGPathElementMoveToPoint) {
			contours.push_back({ point_of(element.points[0], true) });
			return;
		}
		if (contours.empty()) {
			return;
		}
		std::vector<Point> &now = contours.back();
		switch (element.type) {
			case kCGPathElementAddLineToPoint:
				now.push_back(point_of(element.points[0], true));
				break;
			case kCGPathElementAddQuadCurveToPoint:
				now.push_back(point_of(element.points[0], false));
				now.push_back(point_of(element.points[1], true));
				break;
			case kCGPathElementAddCurveToPoint: {
				// Two curves of the second degree for one of the third.
				const Point a = now.back(), b = point_of(element.points[0], true), c = point_of(element.points[1], true), d = point_of(element.points[2], true);
				const Point middle = { (a.x + 3 * b.x + 3 * c.x + d.x) / 8, (a.y + 3 * b.y + 3 * c.y + d.y) / 8, true };
				now.push_back({ a.x + (b.x - a.x) * 0.75, a.y + (b.y - a.y) * 0.75, false });
				now.push_back(middle);
				now.push_back({ d.x + (c.x - d.x) * 0.75, d.y + (c.y - d.y) * 0.75, false });
				now.push_back(d);
				break;
			}
			default:
				break;
		}
	}

	/// Leaves out what a reader of TrueType finds itself: half of all points.
	static std::vector<Point> simple(std::vector<Point> points) {
		const auto is_close = [](const Point &a, const Point &b) { return std::abs(a.x - b.x) < 0.5 && std::abs(a.y - b.y) < 0.5; };
		while (points.size() > 1 && points.back().on && is_close(points.back(), points.front())) {
			points.pop_back();
		}
		const auto without = [&points](const auto &is_spare) {
			std::vector<Point> out;
			for (size_t i = 0; i < points.size(); i++) {
				const Point &before = out.empty() ? points.back() : out.back();
				if (!is_spare(before, points[i], points[(i + 1) % points.size()])) {
					out.push_back(points[i]);
				}
			}
			points = std::move(out);
		};
		// A curve that is a line.
		without([](const Point &a, const Point &p, const Point &b) { return !p.on && a.on && b.on && is_between(p, a, b); });
		// A point on a line.
		without([](const Point &a, const Point &p, const Point &b) { return p.on && a.on && b.on && is_between(p, a, b); });
		// The middle of two points that are not on the curve.
		without([](const Point &a, const Point &p, const Point &b) { return p.on && !a.on && !b.on && std::hypot(p.x - (a.x + b.x) / 2, p.y - (a.y + b.y) / 2) < TOLERANCE; });
		return points;
	}

public:
	Outline(CTFontRef font, CGGlyph glyph) {
		if (const Owned<CGPathRef> path{ CTFontCreatePathForGlyph(font, glyph, nullptr) }) {
			CGPathApply(path.get(), this, [](void *self, const CGPathElement *element) { static_cast<Outline *>(self)->add(*element); });
		}
		std::vector<std::vector<Point>> kept;
		for (std::vector<Point> &contour : contours) {
			std::vector<Point> points = simple(std::move(contour));
			if (points.size() > 2) {
				kept.push_back(std::move(points));
			}
		}
		contours = std::move(kept);
	}

	/// The entry of `glyf`, with a length that is a multiple of four. Empty for a glyph that draws nothing.
	Bytes entry() const {
		Bytes out;
		if (contours.empty()) {
			return out;
		}
		int box[4] = { INT16_MAX, INT16_MAX, INT16_MIN, INT16_MIN };
		Bytes flags, xs, ys;
		int x = 0, y = 0;
		const auto coordinate = [](Bytes &into, int step, uint8_t is_short, uint8_t same) -> uint8_t {
			if (step == 0) {
				return same;
			}
			if (std::abs(step) < 256) {
				into.push_back(uint8_t(std::abs(step)));
				return is_short | (step > 0 ? same : 0);
			}
			put(into, uint32_t(step), 2);
			return 0;
		};
		put(out, uint32_t(contours.size()), 2);
		out.resize(10);
		int count = 0;
		for (const std::vector<Point> &contour : contours) {
			for (const Point &point : contour) {
				const int next_x = int(std::lround(point.x)), next_y = int(std::lround(point.y));
				uint8_t flag = point.on ? ON_CURVE : 0;
				flag |= coordinate(xs, next_x - x, SHORT_X, SAME_X);
				flag |= coordinate(ys, next_y - y, SHORT_Y, SAME_Y);
				flags.push_back(flag);
				x = next_x;
				y = next_y;
				box[0] = std::min(box[0], x);
				box[1] = std::min(box[1], y);
				box[2] = std::max(box[2], x);
				box[3] = std::max(box[3], y);
			}
			count += int(contour.size());
			put(out, uint32_t(count - 1), 2);
		}
		for (size_t i = 0; i < 4; i++) {
			put_at(out, 2 + 2 * i, uint32_t(box[i]), 2);
		}
		// No instructions.
		put(out, 0, 2);
		for (size_t i = 0; i < flags.size();) {
			size_t same = 1;
			while (i + same < flags.size() && flags[i + same] == flags[i] && same < 256) {
				same++;
			}
			if (same > 2) {
				out.push_back(flags[i] | REPEATS);
				out.push_back(uint8_t(same - 1));
			} else {
				out.insert(out.end(), same, flags[i]);
			}
			i += same;
		}
		out.insert(out.end(), xs.begin(), xs.end());
		out.insert(out.end(), ys.begin(), ys.end());
		out.resize((out.size() + 3) / 4 * 4);
		return out;
	}

	int points() const {
		size_t out = 0;
		for (const std::vector<Point> &contour : contours) {
			out += contour.size();
		}
		return int(out);
	}
	int size() const { return int(contours.size()); }
};

/// The characters of the font, each with its new glyph. The old glyphs are in the order of the new ones.
struct Characters {
	std::vector<std::pair<uint32_t, uint32_t>> glyph_of;
	std::vector<CGGlyph> glyphs = { 0 };

	explicit Characters(CTFontRef font) {
		std::unordered_map<CGGlyph, uint32_t> known;
		const auto add = [&](uint32_t character, CGGlyph glyph) {
			if (glyph == 0) {
				return;
			}
			const auto [found, is_new] = known.try_emplace(glyph, uint32_t(glyphs.size()));
			if (is_new) {
				glyphs.push_back(glyph);
			}
			glyph_of.emplace_back(character, found->second);
		};
		constexpr uint32_t BLOCK = 256;
		UniChar units[2 * BLOCK];
		CGGlyph found[2 * BLOCK];
		for (uint32_t from = 0; from < 0x10000; from += BLOCK) {
			if (from >= 0xD800 && from < 0xE000) {
				continue;
			}
			for (uint32_t i = 0; i < BLOCK; i++) {
				units[i] = UniChar(from + i);
			}
			CTFontGetGlyphsForCharacters(font, units, found, BLOCK);
			for (uint32_t i = 0; i < BLOCK; i++) {
				add(from + i, found[i]);
			}
		}
		// Signs in frames, and the planes with rare ideographs. The second glyph of a pair is 0.
		for (uint32_t from = 0x10000; from < 0x33500; from += BLOCK) {
			for (uint32_t i = 0; i < BLOCK; i++) {
				CFStringGetSurrogatePairForLongCharacter(from + i, &units[2 * i]);
			}
			CTFontGetGlyphsForCharacters(font, units, found, 2 * BLOCK);
			for (uint32_t i = 0; i < BLOCK; i++) {
				add(from + i, found[2 * i]);
			}
		}
	}

	Bytes table() const {
		struct Group {
			uint32_t from, to, glyph;
		};
		std::vector<Group> groups;
		for (const auto &[character, glyph] : glyph_of) {
			if (!groups.empty() && groups.back().to + 1 == character && groups.back().glyph + (character - groups.back().from) == glyph) {
				groups.back().to = character;
			} else {
				groups.push_back({ character, character, glyph });
			}
		}
		Bytes out;
		// One list, for all of Unicode on Windows, in the format 12.
		put(out, 0, 2);
		put(out, 1, 2);
		put(out, 3, 2);
		put(out, 10, 2);
		put(out, 12, 4);
		put(out, 12, 2);
		put(out, 0, 2);
		put(out, uint32_t(16 + 12 * groups.size()), 4);
		put(out, 0, 4);
		put(out, uint32_t(groups.size()), 4);
		for (const Group &group : groups) {
			put(out, group.from, 4);
			put(out, group.to, 4);
			put(out, group.glyph, 4);
		}
		return out;
	}
};

Bytes copy_of(CTFontRef font, uint32_t table, size_t size) {
	const Owned<CFDataRef> data(CTFontCopyTable(font, table, kCTFontTableOptionNoOptions));
	if (!data || size_t(CFDataGetLength(data.get())) < size) {
		return Bytes();
	}
	return Bytes(CFDataGetBytePtr(data.get()), CFDataGetBytePtr(data.get()) + CFDataGetLength(data.get()));
}

Bytes names(const std::string &family, const std::string &style, const std::string &postscript) {
	const std::pair<int, std::string> texts[] = { { 1, family }, { 2, style }, { 4, family + " " + style }, { 6, postscript } };
	Bytes out, letters;
	put(out, 0, 2);
	put(out, 4, 2);
	put(out, 6 + 12 * 4, 2);
	for (const auto &[number, text] : texts) {
		// English of Windows.
		put(out, 3, 2);
		put(out, 1, 2);
		put(out, 0x409, 2);
		put(out, uint32_t(number), 2);
		put(out, uint32_t(2 * text.size()), 2);
		put(out, uint32_t(letters.size()), 2);
		for (const char letter : text) {
			put(letters, uint8_t(letter), 2);
		}
	}
	out.insert(out.end(), letters.begin(), letters.end());
	return out;
}

uint32_t sum_of(const Bytes &data) {
	uint32_t out = 0;
	for (size_t i = 0; i < data.size(); i++) {
		out += uint32_t(data[i]) << (24 - 8 * (i % 4));
	}
	return out;
}

Bytes file_of(std::map<uint32_t, Bytes> tables) {
	const uint32_t count = uint32_t(tables.size());
	uint32_t power = 1, step = 0;
	while (power * 2 <= count) {
		power *= 2;
		step++;
	}
	Bytes out;
	put(out, 0x00010000, 4);
	put(out, count, 2);
	put(out, power * 16, 2);
	put(out, step, 2);
	put(out, (count - power) * 16, 2);
	size_t at = 12 + 16 * count, head = 0;
	for (auto &[name, data] : tables) {
		put(out, name, 4);
		put(out, sum_of(data), 4);
		put(out, uint32_t(at), 4);
		put(out, uint32_t(data.size()), 4);
		head = name == HEAD ? at : head;
		data.resize((data.size() + 3) / 4 * 4);
		at += data.size();
	}
	out.reserve(at);
	for (const auto &[name, data] : tables) {
		out.insert(out.end(), data.begin(), data.end());
	}
	put_at(out, head + 8, 0xB1B0AFBA - sum_of(out), 4);
	return out;
}

/// The whole font as a file of TrueType. Empty when the system font has a form that this does not know.
Bytes written(CTFontRef font, const Cut &cut, const std::string &family, const std::string &postscript) {
	const Characters characters(font);
	const std::vector<CGGlyph> &glyphs = characters.glyphs;
	std::map<uint32_t, Bytes> tables = {
		{ HEAD, copy_of(font, HEAD, 54) },
		{ HHEA, copy_of(font, HHEA, 36) },
		{ OS2, copy_of(font, OS2, 78) },
		{ CMAP, characters.table() },
		{ NAME, names(family, cut.style, postscript) },
	};
	if (glyphs.size() < 2 || glyphs.size() > UINT16_MAX || tables[HEAD].empty() || tables[HHEA].empty() || tables[OS2].empty()) {
		return {};
	}

	std::vector<CGSize> advances(glyphs.size());
	CTFontGetAdvancesForGlyphs(font, kCTFontOrientationHorizontal, glyphs.data(), advances.data(), CFIndex(glyphs.size()));
	Bytes &outlines = tables[GLYF], &places = tables[LOCA], &widths = tables[HMTX];
	int most_points = 0, most_contours = 0;
	for (size_t i = 0; i < glyphs.size(); i++) {
		const Outline outline(font, glyphs[i]);
		const Bytes entry = outline.entry();
		put(places, uint32_t(outlines.size()), 4);
		put(widths, uint32_t(std::lround(advances[i].width)), 2);
		// The left end of the glyph.
		put(widths, entry.empty() ? 0 : uint32_t(entry[2]) << 8 | entry[3], 2);
		outlines.insert(outlines.end(), entry.begin(), entry.end());
		most_points = std::max(most_points, outline.points());
		most_contours = std::max(most_contours, outline.size());
	}
	put(places, uint32_t(outlines.size()), 4);

	// The checksum of the file is 0 while it is counted, and `loca` has whole numbers.
	put_at(tables[HEAD], 8, 0, 4);
	put_at(tables[HEAD], 50, 1, 2);
	put_at(tables[HHEA], 34, uint32_t(glyphs.size()), 2);
	put_at(tables[OS2], 4, uint32_t(cut.weight), 2);
	Bytes &limits = tables[MAXP];
	put(limits, 0x00010000, 4);
	put(limits, uint32_t(glyphs.size()), 2);
	put(limits, uint32_t(most_points), 2);
	put(limits, uint32_t(most_contours), 2);
	limits.resize(32);
	// Two zones as in a font without instructions.
	put_at(limits, 14, 2, 2);
	Bytes &postscript_table = tables[POST];
	put(postscript_table, 0x00030000, 4);
	postscript_table.resize(32);
	return file_of(std::move(tables));
}

/// Keeps a file under a name, and no other one that starts like it. A reader never sees a part of it.
void keep(const std::filesystem::path &folder, const std::string &start, const std::string &name, const Bytes &data) {
	std::error_code error;
	std::filesystem::create_directories(folder, error);
	for (const auto &entry : std::filesystem::directory_iterator(folder, error)) {
		if (entry.path().filename().string().compare(0, start.size(), start) == 0) {
			std::error_code ignored;
			std::filesystem::remove(entry.path(), ignored);
		}
	}
	const std::filesystem::path part = folder / (name + ".part");
	std::ofstream file(part, std::ios::binary);
	file.write(reinterpret_cast<const char *>(data.data()), std::streamsize(data.size()));
	file.close();
	if (file) {
		std::filesystem::rename(part, folder / name, error);
	} else {
		std::filesystem::remove(part, error);
	}
}

} // namespace

int weight_of_cut(int wanted) {
	return cut_for(wanted).weight;
}

std::vector<uint8_t> truetype(const std::string &family, int weight, const std::string &folder) {
	const std::string start = "pingfang ";
	if (family.compare(0, start.size(), start) != 0) {
		return {};
	}
	std::string language = family.substr(start.size());
	std::transform(language.begin(), language.end(), language.begin(), [](char letter) { return letter >= 'a' && letter <= 'z' ? char(letter - 32) : letter; });
	const Cut &cut = cut_for(weight);
	const std::string postscript = "PingFang" + language + "-" + cut.style;
	const Owned<CFStringRef> name = core_foundation::text_of(postscript);
	// One unit of the font for each unit of Core Text.
	const Owned<CTFontRef> any(name ? CTFontCreateWithName(name.get(), 0.0, nullptr) : nullptr);
	const Owned<CTFontRef> font(any ? CTFontCreateCopyWithAttributes(any.get(), CTFontGetUnitsPerEm(any.get()), nullptr, nullptr) : nullptr);
	if (!font || core_foundation::text_of(Owned<CFStringRef>(CTFontCopyPostScriptName(font.get())).get()) != postscript) {
		return {};
	}
	// The checksum of the system font: a new system can have a new one.
	const Bytes head = copy_of(font.get(), HEAD, 54);
	if (head.empty()) {
		return {};
	}
	char sum[9];
	std::snprintf(sum, sizeof(sum), "%02x%02x%02x%02x", head[8], head[9], head[10], head[11]);
	const std::string kept = postscript + "-" + FORMAT + "-" + sum + ".ttf";
	if (!folder.empty()) {
		std::ifstream file(std::filesystem::path(folder) / kept, std::ios::binary);
		Bytes data{ std::istreambuf_iterator<char>(file), std::istreambuf_iterator<char>() };
		if (!data.empty()) {
			return data;
		}
	}
	const Bytes out = written(font.get(), cut, "PingFang " + language, postscript);
	if (!folder.empty() && !out.empty()) {
		keep(folder, postscript + "-", kept, out);
	}
	return out;
}

} // namespace apple_outlines
