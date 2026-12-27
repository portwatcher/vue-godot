#pragma once

#include <algorithm>
#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <functional>
#include <map>
#include <optional>
#include <string>
#include <utility>
#include <vector>

/// Reads a part of a font collection (`.ttc`, `.otc`). The Chinese one of macOS has 78 MB for 24 faces: six weights for four
/// languages. A page uses one or two of the weights.
///
/// The faces of one weight have the same outlines, which are nearly all of their bytes. A part therefore has all faces with
/// the outlines of the wanted one. Text in several languages then does not load the same outlines again.
///
/// This knows nothing of Godot, so that threads and tests can use it. Every number of a file can be wrong.
namespace font_collection {

/// Copies bytes from a place of the file. False when they are not all there.
using Read = std::function<bool(uint64_t at, uint8_t *into, size_t size)>;

inline uint32_t number(const uint8_t *at, int bytes) {
	uint32_t out = 0;
	for (int i = 0; i < bytes; i++) {
		out = out << 8 | at[i];
	}
	return out;
}

inline void write(uint8_t *at, uint32_t value) {
	for (int i = 0; i < 4; i++) {
		at[i] = uint8_t(value >> (24 - 8 * i));
	}
}

/// A table by its place in the file and its length. Faces share tables.
using Span = std::pair<uint32_t, uint32_t>;

/// The first weight that is bold.
constexpr int BOLD = 600;

/// How badly a face fits. A bold one only stands in where there is no other: with W3 and W6, 500 is W3 as in browsers.
inline int64_t cost_of(bool named, int has, int wanted) {
	return (named ? 0 : 10000) + (wanted < BOLD && has >= BOLD ? 1000 : 0) + std::abs(has - wanted);
}

struct Face {
	/// The family as Godot tells it, in small letters.
	std::string family;
	int weight = 0;
	/// The header and the list of tables as they are in the file.
	std::vector<uint8_t> directory;
	std::vector<Span> tables;

	Span outlines() const {
		return *std::max_element(tables.begin(), tables.end(), [](const Span &a, const Span &b) { return a.second < b.second; });
	}
};

/// A collection with some faces of another one.
struct Part {
	/// The first of its faces, as a name. -1 for the whole file.
	int first = -1;
	uint32_t size = 0;
	std::vector<uint8_t> head;
	/// The tables by their old place, and their new place.
	std::map<Span, uint32_t> tables;

	/// Writes `size` bytes.
	bool fill(const Read &read, uint8_t *into) const {
		std::memcpy(into, head.data(), head.size());
		for (const auto &[from, to] : tables) {
			if (!read(from.first, into + to, from.second)) {
				return false;
			}
			for (uint32_t end = to + from.second; end % 4 != 0; end++) {
				into[end] = 0;
			}
		}
		return true;
	}
};

class Collection {
	static constexpr uint32_t COLLECTION = 0x74746366, OS2 = 0x4F532F32, NAME = 0x6E616D65;
	/// Godot tells the family with the number 1 also where a font has a typographic one, 16.
	static constexpr uint32_t FAMILY = 1, WWS_FAMILY = 21;
	static constexpr uint32_t MAX_FACES = 256, MAX_TABLES = 256, MAX_NAMES = 1 << 22;

	std::vector<Face> faces;
	uint64_t file_size = 0;

	/// A name by its number, with the rules of FreeType: the English one of Windows, then one of the Macintosh, then any of
	/// Windows, then one of Unicode. Everything that is not ASCII becomes a question mark.
	static std::string name_of(const std::vector<uint8_t> &data, uint32_t wanted) {
		const uint32_t names = number(&data[2], 2), texts = number(&data[4], 2);
		const auto record = [&](int i) { return &data[size_t(6 + 12 * i)]; };
		int windows = -1, mac = -1, mac_english = -1, unicode = -1;
		bool english = false;
		for (int i = 0; i < int(names) && size_t(6 + 12 * (i + 1)) <= data.size(); i++) {
			const uint8_t *entry = record(i);
			const uint32_t platform = number(entry, 2), encoding = number(entry + 2, 2), language = number(entry + 4, 2), length = number(entry + 8, 2);
			if (number(entry + 6, 2) != wanted || length == 0 || size_t(texts + number(entry + 10, 2) + length) > data.size()) {
				continue;
			}
			if (platform == 0 || platform == 2) {
				unicode = i;
			} else if (platform == 1 && language == 0) {
				mac_english = i;
			} else if (platform == 1 && encoding == 0) {
				mac = i;
			} else if (platform == 3 && (encoding == 0 || encoding == 1 || encoding == 10)) {
				const bool now = (language & 0x3FF) == 9;
				if (windows < 0 || now) {
					windows = i;
					english = now;
				}
			}
		}
		mac = mac_english >= 0 ? mac_english : mac;
		const int found = windows >= 0 && (mac < 0 || english) ? windows : (mac >= 0 ? mac : unicode);
		if (found < 0) {
			return std::string();
		}
		const uint8_t *entry = record(found);
		const uint8_t *text = &data[texts + number(entry + 10, 2)];
		const uint32_t length = number(entry + 8, 2), step = found == mac ? 1 : 2;
		std::string out;
		for (uint32_t i = 0; i + step <= length; i += step) {
			const uint32_t c = number(text + i, int(step));
			if (c == 0) {
				break;
			}
			out += c < 32 || c > 127 ? '?' : (c >= 'A' && c <= 'Z' ? char(c + 32) : char(c));
		}
		return out;
	}

	bool read_face(const Read &read, uint64_t start, Face &face) {
		uint8_t head[12];
		if (!read(start, head, sizeof(head))) {
			return false;
		}
		const uint32_t count = number(head + 4, 2);
		if (count == 0 || count > MAX_TABLES) {
			return false;
		}
		face.directory.resize(12 + 16 * count);
		if (!read(start, face.directory.data(), face.directory.size())) {
			return false;
		}
		Span os2, name;
		for (uint32_t i = 0; i < count; i++) {
			const uint8_t *entry = &face.directory[12 + 16 * i];
			const Span span(number(entry + 8, 4), number(entry + 12, 4));
			if (uint64_t(span.first) + span.second > file_size) {
				return false;
			}
			face.tables.push_back(span);
			if (number(entry, 4) == OS2) {
				os2 = span;
			} else if (number(entry, 4) == NAME) {
				name = span;
			}
		}
		uint8_t style[6];
		std::vector<uint8_t> names(name.second <= MAX_NAMES ? name.second : 0);
		if (os2.second < sizeof(style) || names.size() < 6 || !read(os2.first, style, sizeof(style)) || !read(name.first, names.data(), names.size())) {
			return false;
		}
		face.weight = int(number(style + 4, 2));
		face.family = name_of(names, FAMILY);
		// FreeType can prefer this one, and no font was at hand to see what Godot then tells.
		return face.weight > 0 && name_of(names, WWS_FAMILY).empty();
	}

public:
	/// Nothing for a file with one font, and for a file with anything that looks wrong.
	static std::optional<Collection> open(const Read &read, uint64_t size) {
		uint8_t head[12];
		if (!read(0, head, sizeof(head)) || number(head, 4) != COLLECTION) {
			return std::nullopt;
		}
		const uint32_t count = number(head + 8, 4);
		if (count == 0 || count > MAX_FACES) {
			return std::nullopt;
		}
		std::vector<uint8_t> starts(4 * count);
		if (!read(12, starts.data(), starts.size())) {
			return std::nullopt;
		}
		Collection out;
		out.file_size = size;
		out.faces.resize(count);
		for (uint32_t i = 0; i < count; i++) {
			if (!out.read_face(read, number(&starts[4 * i], 4), out.faces[i])) {
				return std::nullopt;
			}
		}
		return out;
	}

	const std::vector<Face> &all() const { return faces; }

	/// See `cost_of`. `name` is in small letters, and the end of a family name or all of it.
	int64_t cost(int face, const std::string &name, int weight) const {
		const std::string &family = faces[size_t(face)].family;
		const bool named = family.size() >= name.size() && family.compare(family.size() - name.size(), name.size(), name) == 0;
		return cost_of(named, faces[size_t(face)].weight, weight);
	}

	/// The first of the faces that fit best.
	int best(const std::string &name, int weight) const {
		int out = 0;
		for (int i = 1; i < int(faces.size()); i++) {
			if (cost(i, name, weight) < cost(out, name, weight)) {
				out = i;
			}
		}
		return out;
	}

	/// The part with this face and all others that have its outlines, in the order of the file.
	Part part_with(int face) const {
		const Span outlines = faces[size_t(face)].outlines();
		std::vector<int> members;
		for (int i = 0; i < int(faces.size()); i++) {
			if (faces[size_t(i)].outlines() == outlines) {
				members.push_back(i);
			}
		}
		Part part;
		if (members.size() == faces.size()) {
			return part;
		}
		part.head.resize(12 + 4 * members.size());
		write(&part.head[0], COLLECTION);
		write(&part.head[4], 0x00010000);
		write(&part.head[8], uint32_t(members.size()));
		for (size_t i = 0; i < members.size(); i++) {
			const Face &member = faces[size_t(members[i])];
			write(&part.head[12 + 4 * i], uint32_t(part.head.size()));
			part.head.insert(part.head.end(), member.directory.begin(), member.directory.end());
			for (const Span &span : member.tables) {
				part.tables[span] = 0;
			}
		}
		uint64_t end = part.head.size();
		for (auto &[from, to] : part.tables) {
			to = uint32_t(end);
			end += (uint64_t(from.second) + 3) / 4 * 4;
			// Only a broken file has more in a part than in the whole.
			if (end >= file_size || end > INT32_MAX) {
				return Part();
			}
		}
		for (size_t i = 0; i < members.size(); i++) {
			const Face &member = faces[size_t(members[i])];
			const uint32_t start = number(&part.head[12 + 4 * i], 4);
			for (size_t t = 0; t < member.tables.size(); t++) {
				write(&part.head[start + 12 + 16 * t + 8], part.tables[member.tables[t]]);
			}
		}
		part.first = members[0];
		part.size = uint32_t(end);
		return part;
	}
};

} // namespace font_collection
