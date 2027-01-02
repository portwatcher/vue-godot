#pragma once

#include "font_collection.h"

#include <godot_cpp/classes/text_server.hpp>
#include <godot_cpp/templates/hash_map.hpp>
#include <godot_cpp/templates/hash_set.hpp>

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
	/// The same for a file that is read when the first text needs it.
	void add_face_at(const String &family, const String &path, const String &ranges);
	/// A family list at one weight, slant and language.
	uint32_t open(const String &families, int weight, bool italic, const String &language);
	/// Starts to read the system fonts for these languages in other threads. The first text then finds them in memory.
	void warm(const PackedStringArray &languages);
	void set_pixel_ratio(float ratio);
	/// Ascent and descent of a font of 1 px.
	Vector2 metrics(uint32_t font) const { return Vector2(fonts[font].ascent, fonts[font].descent); }
	const String &language(uint32_t font) const { return fonts[font].language; }
	/// How many fonts the list has. It grows with the first character that needs a system font.
	size_t files_of(uint32_t font) const { return fonts[font].members.size(); }
	/// `size` is in CSS pixels. Fonts with an optical size axis have another cut for each size.
	void split(uint32_t font, float size, const String &text, std::vector<Part> &out);
	/// How to shape and draw text of `size` CSS pixels.
	///
	/// Godot sends the whole texture of a font to the graphics card again after each new glyph that it draws, and a page
	/// has up to a hundred of them. `prepare` makes the glyphs before the drawing, so that one time is enough. This only
	/// finds glyphs with a whole number of pixels. On dense screens the text is therefore shaped at 16 px and scaled.
	struct Cut {
		int shaped = 0;
		/// Pixels of the screen, or 0 where `prepare` cannot help.
		int drawn = 0;
		bool dense = false;
	};
	Cut cut_for(float size) const;
	/// Pixels of the screen for each pixel of a text that was shaped for a dense screen and has this scale.
	float density(float scale) const;
	/// Remembers the characters of a text for `prepare`.
	void expect(const Part &part, const String &text, const Cut &cut);
	/// Makes the glyphs of new characters. Call it before drawing.
	void prepare();
	/// Shaping needs widths with fractions of a pixel. Drawing at a scale must not move glyphs by such fractions.
	void set_drawing(bool drawing);
	/// What a font of the lists above is, for tests.
	struct Look {
		String family;
		int weight = 0;
		/// Drawn thicker, because the file is not bold.
		bool thicker = false;
	};
	Look look_of(const RID &font) const;

private:
	using Ranges = std::vector<std::pair<char32_t, char32_t>>;
	struct Face {
		String family;
		PackedByteArray data;
		/// Where `data` comes from, if it is not there yet.
		String path;
		Ranges ranges;

		/// Whether a text with this character can use the file.
		bool covers(char32_t c) const;
	};
	struct Member {
		/// A font of the system, or the cut of `face` after `opened` was called.
		RID rid;
		/// The file of the application.
		int face = -1;
		/// The ends of the optical size axis, for a font that has one.
		Vector2i optical;
	};
	struct Font {
		std::vector<Member> members;
		PackedStringArray families;
		String language;
		int weight = 400;
		bool italic = false;
		bool ranged = false;
#ifdef WINDOWS_ENABLED
		/// Whether the list has the font of its language, see `add_system`.
		bool complete = false;
#endif
		/// Characters outside of ASCII that are known: a file has them, or the system has none. The number is the first member
		/// to try for this character. It is 0 where Godot has to look through all of them.
		HashMap<char32_t, uint8_t> seen;
		float ascent = 0.0f;
		float descent = 0.0f;
	};

	Ref<TextServer> ts;
	std::vector<Face> faces;
	std::vector<Font> fonts;
	/// Where the bytes of a system font come from.
	struct Source {
		/// The path, and the number of a face when it is a part of the file.
		String key;
		font_collection::Part part;
		/// See `font_collection::Collection::cost`.
		int64_t cost = 0;
		/// The family that `apple_outlines` writes in place of the file.
		std::string written;
	};
	/// Contents of the system fonts by `Source::key`. They are large, and several weights use the same bytes.
	HashMap<String, PackedByteArray> files;
	/// The faces of each system font by path. Null for a file that is read as a whole.
	HashMap<String, std::shared_ptr<const font_collection::Collection>> collections;
	/// A font that another thread reads into `data`.
	struct Reading {
		String key;
		font_collection::Part part;
		PackedByteArray data;
		std::vector<uint8_t> written;
		FILE *file = nullptr;
		bool complete = false;
		std::thread thread;
	};
	std::vector<std::unique_ptr<Reading>> readings;
	/// All font objects, by their file and look. Font lists of several languages and sizes share them.
	HashMap<String, RID> cuts;
	/// The weights that the files of system fonts say they have, or the ones asked of a file with an axis.
	HashMap<RID, int> weights;
	/// Faces in `cuts` that stand in for one that is not bold enough.
	HashMap<String, RID> stand_ins;
	float pixel_ratio = 1.0f;
	/// Characters by the hash of their font list and size.
	HashMap<uint64_t, HashSet<char32_t>> expected;
	struct Glyph {
		RID font;
		int pixels = 0;
		int64_t index = 0;
	};
	std::vector<Glyph> missing;
	bool drawing = false;
	/// The system fonts by path, and whether Godot can read them.
	HashMap<String, bool> readable;
#ifdef IOS_ENABLED
	/// The ones that `apple_outlines` has to write.
	HashMap<String, bool> unwritten;
#endif
	/// Whether there is one that it cannot read.
	bool refuses = false;
	bool is_dense() const { return pixel_ratio >= 1.5f; }
	int dense_pixels(float scale) const;

	struct Named {
		String path;
		String name;
	};
	bool can_read(const String &path);
	void refuse(const String &path);
	void stop_fallback();
	/// Whether `apple_outlines` has to write this file for Godot.
	bool needs_writing(const String &path);
	Named first_of(const PackedStringArray &names, int weight, bool italic);
	Source source_of(const String &path, const String &name, int weight);
	void read_ahead(const String &path, const String &name, int weight);
	const PackedByteArray &contents(const String &path, const Source &source, int weight);
	RID cut(const PackedByteArray &data, int weight, bool italic, float optical_size = 0.0f) const;
	const PackedByteArray &data_of(int face);
	RID cut_of(int face, int weight, bool italic, int twice_size = 0);
	const RID &opened(Member &member, const Font &font);
	bool may_have(const Member &member, char32_t c) const { return member.face < 0 || faces[size_t(member.face)].covers(c); }
	bool has(Member &member, const Font &font, char32_t c) { return may_have(member, c) && ts->font_has_char(opened(member, font), c); }
	RID at_size(Member &member, const Font &font, float size);
	RID open_named(const String &family, const Font &font);
	RID open_system(const String &path, const String &name, const Font &font, char32_t sample);
	void add_system(Font &font, char32_t sample);
	void check_line_breaks();
	/// Makes Godot load its line break rules for a language. Returns whether a line can end between two ideographs.
	bool load_line_breaks(const String &language);
	bool checked_breaks = false;
};

} // namespace godot
