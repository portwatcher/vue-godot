#include "system_fonts.h"

#include <godot_cpp/classes/os.hpp>

#ifdef __ANDROID__
#include <godot_cpp/classes/file_access.hpp>
#include <godot_cpp/classes/xml_parser.hpp>
#include <godot_cpp/templates/hash_map.hpp>
#include <godot_cpp/templates/hash_set.hpp>

#include <unistd.h>

#include <cstdlib>
#include <vector>
#endif

#ifdef MACOS_ENABLED
#include <CoreText/CoreText.h>

#include <memory>
#include <string>
#include <unordered_map>
#endif

namespace godot::system_fonts {

#ifdef __ANDROID__

namespace {

/// What Godot 4.8 keeps for each font, see `OS_Android::_load_system_font_config`. The reading and the scores below follow
/// that file, so that the change does not choose another font.
struct Entry {
	String name;
	String path;
	HashSet<String> languages;
	HashSet<String> scripts;
	int weight = 400;
	int stretch = 100;
	int priority = 0;
	bool italic = false;
};

struct Table {
	std::vector<Entry> entries;
	HashMap<String, String> aliases;
};

void add_languages(Entry &entry, const String &codes) {
	const PackedStringArray list = codes.split(",");
	for (int64_t i = 0; i < list.size(); i++) {
		const PackedStringArray parts = list[i].split("-");
		if (parts.size() >= 1 && parts[0] != "und") {
			if (parts[0] == "ko") {
				entry.scripts.insert("Hani");
				entry.scripts.insert("Hang");
			} else if (parts[0] == "ja") {
				entry.scripts.insert("Hani");
				entry.scripts.insert("Kana");
				entry.scripts.insert("Hira");
			}
			if (!parts[0].is_empty()) {
				entry.languages.insert(parts[0]);
			}
		}
		if (parts.size() < 2) {
			continue;
		}
		const String &script = parts[1];
		if (script == "Aran") {
			entry.scripts.insert("Arab");
		} else if (script == "Cyrs") {
			entry.scripts.insert("Cyrl");
		} else if (script == "Hanb") {
			entry.scripts.insert("Hani");
			entry.scripts.insert("Bopo");
		} else if (script == "Hans" || script == "Hant") {
			entry.scripts.insert("Hani");
		} else if (script == "Syrj" || script == "Syre" || script == "Syrn") {
			entry.scripts.insert("Syrc");
		}
		if (!script.is_empty() && script != "Zsym" && script != "Zsye" && script != "Zmth") {
			entry.scripts.insert(script);
		}
	}
}

/// An empty table is one that this cannot read.
Table read_table() {
	Table table;
	const char *variable = std::getenv("ANDROID_ROOT");
	const String root = variable != nullptr ? variable : "/system";
	const PackedByteArray data = FileAccess::get_file_as_bytes(root.path_join("etc/fonts.xml"));
	Ref<XMLParser> parser;
	parser.instantiate();
	if (data.is_empty() || parser->open_buffer(data) != OK) {
		return table;
	}
	const auto attribute = [&](const char *name) { return parser->get_named_attribute_value_safe(name).strip_edges(); };
	Entry next;
	String family, fallback;
	bool in_font = false;
	while (parser->read() == OK) {
		switch (parser->get_node_type()) {
			case XMLParser::NODE_ELEMENT: {
				const String node = parser->get_node_name();
				in_font = node == "font";
				if (node == "familyset") {
					if (attribute("version").to_int() < 21) {
						return Table();
					}
				} else if (node == "alias") {
					const String name = attribute("name"), to = attribute("to");
					if (!name.is_empty() && !to.is_empty()) {
						table.aliases[name] = to;
					}
				} else if (node == "family") {
					family = attribute("name");
					add_languages(next, attribute("lang"));
				} else if (in_font) {
					fallback = attribute("fallbackFor");
					next.weight = parser->has_attribute("weight") ? int(attribute("weight").to_int()) : 400;
					next.italic = attribute("style") == "italic";
				}
			} break;
			case XMLParser::NODE_TEXT: {
				if (!in_font) {
					break;
				}
				next.path = root.path_join("fonts").path_join(parser->get_node_data().strip_edges());
				if (access(next.path.utf8().get_data(), F_OK) != 0) {
					break;
				}
				next.name = family;
				if (family.is_empty() && !fallback.is_empty()) {
					next.name = fallback;
					next.priority = 2;
				}
				if (next.name.is_empty()) {
					next.name = "sans-serif";
					next.priority = 5;
				}
				if (next.name.ends_with("-condensed")) {
					next.stretch = 75;
					next.name = next.name.trim_suffix("-condensed");
				}
				table.entries.push_back(next);
			} break;
			case XMLParser::NODE_ELEMENT_END: {
				in_font = false;
				const String node = parser->get_node_name();
				if (node == "font") {
					fallback = String();
					next.name = String();
					next.priority = 0;
					next.weight = 400;
					next.stretch = 100;
					next.italic = false;
				} else if (node == "family") {
					next = Entry();
					family = String();
				}
			} break;
			default:
				break;
		}
	}
	return table;
}

const Table &table() {
	static const Table *known = new Table(read_table());
	return *known;
}

String without_alias(const Table &table, const String &name) {
	const String lower = name.to_lower();
	const String *to = table.aliases.getptr(lower);
	return to != nullptr ? *to : lower;
}

int look_score(const Entry &entry, int weight, bool italic) {
	return (20 - std::abs(entry.weight - weight) / 50) + (20 - std::abs(entry.stretch - 100) / 10) + (entry.italic == italic ? 30 : 0);
}

} // namespace

PackedStringArray paths_for_text(const String &name, const String &text, const String &locale, const String &script, int weight, bool italic) {
	const Table &fonts = table();
	if (fonts.entries.empty()) {
		return OS::get_singleton()->get_system_font_path_for_text(name, text, locale, script, weight, 100, italic);
	}
	const String wanted = without_alias(fonts, name);
	const String language = locale.get_slice("_", 0);
	PackedStringArray out;
	int best = 0;
	for (const Entry &entry : fonts.entries) {
		const bool has_script = entry.scripts.has(script);
		if (!entry.scripts.is_empty() && !script.is_empty() && !has_script) {
			continue;
		}
		int score = 0;
		const float similarity = float(entry.name.similarity(wanted));
		if (similarity > 0.0f) {
			score += int(60 * similarity + 5 - entry.priority);
		}
		if (entry.languages.has(locale)) {
			score += 120;
		} else if (entry.languages.has(language)) {
			score += 115;
		}
		score += (has_script ? 240 : 0) + look_score(entry, weight, italic);
		if (score > best) {
			best = score;
			if (!out.has(entry.path)) {
				out.insert(0, entry.path);
			}
		} else if ((score == best || entry.scripts.is_empty()) && !out.has(entry.path)) {
			out.push_back(entry.path);
		}
		if (score >= 490) {
			break;
		}
	}
	return out;
}

String path_of(const String &name, int weight, bool italic) {
	const Table &fonts = table();
	if (fonts.entries.empty()) {
		return OS::get_singleton()->get_system_font_path(name, weight, 100, italic);
	}
	const String wanted = without_alias(fonts, name);
	String out;
	int best = 0;
	for (const Entry &entry : fonts.entries) {
		const int score = (entry.name == wanted ? 65 - entry.priority : 0) + look_score(entry, weight, italic);
		if (score >= 60 && score > best) {
			best = score;
			out = entry.path;
		}
		if (score >= 140) {
			break;
		}
	}
	return out;
}

#else

#ifdef MACOS_ENABLED

namespace {

struct Release {
	void operator()(CFTypeRef object) const { CFRelease(object); }
};
template <typename T>
using Owned = std::unique_ptr<std::remove_pointer_t<T>, Release>;

/// The family that macOS takes for a name, without a download. It is Helvetica for a name that macOS does not know.
String family_for(const String &name) {
	const Owned<CFStringRef> text(CFStringCreateWithCString(nullptr, name.utf8().get_data(), kCFStringEncodingUTF8));
	if (!text) {
		return String();
	}
	const void *key = kCTFontFamilyNameAttribute, *value = text.get();
	const Owned<CFDictionaryRef> attributes(CFDictionaryCreate(nullptr, &key, &value, 1, &kCFTypeDictionaryKeyCallBacks, &kCFTypeDictionaryValueCallBacks));
	const Owned<CTFontDescriptorRef> wanted(CTFontDescriptorCreateWithAttributes(attributes.get()));
	const Owned<CTFontRef> font(CTFontCreateWithFontDescriptorAndOptions(wanted.get(), 0.0, nullptr, kCTFontOptionsPreventAutoDownload));
	if (!font) {
		return String();
	}
	const Owned<CFStringRef> family(CTFontCopyFamilyName(font.get()));
	char out[256];
	return family && CFStringGetCString(family.get(), out, sizeof(out), kCFStringEncodingUTF8) ? String::utf8(out) : String();
}

/// Whether a family is on this Mac. Godot also asks macOS for a font that is not: macOS then tries to download it when it is
/// one of its own, such as STHeiti, and did not answer within a minute.
bool is_installed(const String &name) {
	// No types of Godot: this lives longer than Godot does. It starts with fonts that every Mac has, because each question
	// takes up to 1 ms at the start of an app.
	static std::unordered_map<std::string, bool> known;
	if (known.empty()) {
		for (const char *always : { "apple sd gothic neo", "arial", "courier new", "georgia", "heiti sc", "heiti tc", "helvetica", "helvetica neue", "hiragino kaku gothic pron", "hiragino sans", "hiragino sans gb", "menlo", "monaco", "pingfang hk", "pingfang sc", "pingfang tc", "times", "times new roman" }) {
			known[always] = true;
		}
	}
	const String wanted = name.to_lower();
	const std::string key = wanted.utf8().get_data();
	const auto found = known.find(key);
	if (found != known.end()) {
		return found->second;
	}
	// A list of all families would take 10 ms, and it has neither Times nor the names in other languages.
	const String family = family_for(name).to_lower();
	return known[key] = !family.is_empty() && (family != "helvetica" || wanted == "helvetica");
}

} // namespace

#endif

PackedStringArray paths_for_text(const String &name, const String &text, const String &locale, const String &script, int weight, bool italic) {
	return OS::get_singleton()->get_system_font_path_for_text(name, text, locale, script, weight, 100, italic);
}

String path_of(const String &name, int weight, bool italic) {
#ifdef MACOS_ENABLED
	if (!is_installed(name)) {
		return String();
	}
#endif
	return OS::get_singleton()->get_system_font_path(name, weight, 100, italic);
}

#endif

} // namespace godot::system_fonts
