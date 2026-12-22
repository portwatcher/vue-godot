#pragma once

#include <godot_cpp/classes/text_server.hpp>
#include <godot_cpp/templates/hash_map.hpp>

#include <cstdio>
#include <memory>
#include <thread>
#include <utility>
#include <vector>

namespace godot {

/// The fonts of a surface: the files that the application gave, and the system fonts for Chinese, Japanese and Korean.
///
/// Godot can look for system fonts by itself, but it knows neither the language of the text nor `font-family`. It then
/// takes a serif font on Android and leaves the full-width punctuation next to Latin letters without a glyph.
class Fonts {
public:
	/// Part of a text that uses one list of fonts.
	struct Part {
		int64_t start = 0;
		int64_t length = 0;
		TypedArray<RID> chain;
	};

	explicit Fonts(const Ref<TextServer> &server) :
			ts(server) {}
	~Fonts();
	Fonts(const Fonts &) = delete;
	Fonts &operator=(const Fonts &) = delete;

	/// `ranges` is the value of `unicode-range`, or empty for every character.
	void add_face(const String &family, const PackedByteArray &data, const String &ranges);
	/// A family list at one weight, slant and language.
	uint32_t open(const String &families, int weight, bool italic, const String &language);
	/// Starts to read the system fonts for these languages in other threads. The first text then finds them in memory.
	void warm(const PackedStringArray &languages);
	void set_pixel_ratio(float ratio);
	/// Ascent and descent of a font of 1 px.
	Vector2 metrics(uint32_t font) const { return Vector2(fonts[font].ascent, fonts[font].descent); }
	const String &language(uint32_t font) const { return fonts[font].language; }
	/// `size` is in CSS pixels. Fonts with an optical size axis have another cut for each size.
	void split(uint32_t font, float size, const String &text, std::vector<Part> &out);

private:
	using Ranges = std::vector<std::pair<char32_t, char32_t>>;
	struct Face {
		String family;
		PackedByteArray data;
		Ranges ranges;
	};
	struct Member {
		RID rid;
		Ranges ranges;
		/// For a font with an optical size axis: the file, the ends of the axis, and the cuts by twice the size.
		PackedByteArray data;
		Vector2i optical;
		HashMap<int, RID> sizes;
	};
	struct Font {
		std::vector<Member> members;
		PackedStringArray families;
		String language;
		int weight = 400;
		bool italic = false;
		bool ranged = false;
		/// Whether the system font for East Asian text was looked for.
		bool complete = false;
		float ascent = 0.0f;
		float descent = 0.0f;
	};

	Ref<TextServer> ts;
	std::vector<Face> faces;
	std::vector<Font> fonts;
	/// Contents of the system fonts by path. They are large, and every weight uses the same bytes.
	HashMap<String, PackedByteArray> files;
	/// A file that another thread reads into `data`.
	struct Reading {
		String path;
		PackedByteArray data;
		FILE *file = nullptr;
		bool whole = false;
		std::thread thread;
	};
	std::vector<std::unique_ptr<Reading>> readings;
	float pixel_ratio = 1.0f;

	void read_ahead(const String &path);
	const PackedByteArray &contents(const String &path);
	RID cut(const PackedByteArray &data, int weight, bool italic, float optical_size = 0.0f) const;
	Member member_of(const Face &face, int weight, bool italic) const;
	RID at_size(Member &member, const Font &font, float size);
	RID open_named(const String &family, const Font &font);
	RID open_system(const String &path, const String &name, const Font &font, char32_t sample);
	void add_system(Font &font, char32_t sample);
	void check_line_breaks();
	bool checked_breaks = false;
};

} // namespace godot
