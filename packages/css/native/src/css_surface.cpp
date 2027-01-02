#include "css_surface.h"
#include "slot.h"

#include <godot_cpp/classes/color_picker.hpp>
#include <godot_cpp/classes/display_server.hpp>
#include <godot_cpp/classes/engine.hpp>
#include <godot_cpp/classes/input.hpp>
#include <godot_cpp/classes/input_event_key.hpp>
#include <godot_cpp/classes/input_event_mouse_button.hpp>
#include <godot_cpp/classes/input_event_mouse_motion.hpp>
#include <godot_cpp/classes/input_event_pan_gesture.hpp>
#include <godot_cpp/classes/input_event_screen_drag.hpp>
#include <godot_cpp/classes/input_event_screen_touch.hpp>
#include <godot_cpp/classes/os.hpp>
#include <godot_cpp/classes/popup_panel.hpp>
#include <godot_cpp/classes/rendering_server.hpp>
#include <godot_cpp/classes/text_server_manager.hpp>
#include <godot_cpp/classes/window.hpp>
#include <godot_cpp/core/class_db.hpp>

#ifdef ANDROID_ENABLED
#include <EGL/egl.h>
#endif

#include <algorithm>
#include <array>
#include <chrono>
#include <cmath>
#include <utility>

namespace godot {

namespace {

CssSurface *self(void *user) {
	return static_cast<CssSurface *>(user);
}

Color to_color(const VgcssRgba &c) {
	return Color(c.r, c.g, c.b, c.a);
}

constexpr int32_t MOUSE_ID = 1;
constexpr int32_t FIRST_TOUCH_ID = 2;
/// Pixels for each notch of a mouse wheel, as in Chrome.
#ifdef MACOS_ENABLED
constexpr float WHEEL_STEP = 40.0f; // The factor of the event has the acceleration of the system.
#elif defined(ANDROID_ENABLED)
constexpr float WHEEL_STEP = 64.0f; // Chrome takes the way of the system there, 64 dp.
#else
constexpr float WHEEL_STEP = 100.0f;
#endif
/// Milliseconds between two pictures while a script runs: a little less than a frame, because a screen with 60 pictures a second
/// is the one that waits for the script, and not the script for the screen.
constexpr double GLIDE_EVERY = 15.0;
/// Meta data of a gesture that the window has given before.
constexpr const char *GIVEN_BEFORE = "_vuegodot_given_before";
constexpr float PI = 3.14159265f;

#ifdef MACOS_ENABLED
/// Whether a wheel event comes from a mouse that scrolls by pixels. Godot on macOS gives 32nds of them, and does not say so. The
/// steps of other wheels are whole, or the acceleration gives them other fractions.
bool is_precise(float factor) {
	return factor != std::round(factor) && factor * 32.0f == std::round(factor * 32.0f);
}
#endif

/// Seconds between two looks at the document for a screen reader.
constexpr double TELL_EVERY = 0.1;

/// Chrome does not balance longer texts.
constexpr size_t BALANCED_LINES = 6;

/// Latin letters, ideographs and kana. Letters of other scripts can join, and a soft hyphen shows only at the end of a line.
bool is_plain(char32_t c) {
	return (c < 0x300 && c != 0xAD) || (c >= 0x2010 && c <= 0x2027) || (c >= 0x3000 && c <= 0x9FFF && c != 0x3099 && c != 0x309A) || (c >= 0xFF01 && c <= 0xFF9D);
}

/// Memory for shaped texts that no element shows.
constexpr size_t IDLE_TEXT_BYTES = 4 << 20;
/// Items, texts, boxes and nodes that `sweep` frees at least, of each kind. This many of all take about 0.25 ms on a computer.
constexpr size_t SWEEP_LEAST = 256;
/// More of one kind does not wait: a script can change the page and read its layout again and again before the next frame.
constexpr size_t MOST_WAITING = 16384;
/// A text needs some KB.
constexpr size_t MOST_WAITING_TEXTS = 1024;
/// Widths that a text remembers its lines for. The layout asks for the narrowest lines, and then once or twice for the real ones.
constexpr size_t REMEMBERED_WRAPS = 4;
/// What the process needs for a shaped text and for each of its characters. Godot itself counts only about half of it.
constexpr size_t TEXT_BYTES = 1840, CHARACTER_BYTES = 230;

/// `BOX` is an inline-level box, and `OPENING` and `CLOSING` are the edges of inline elements.
/// `MARK` is a comma, a stop, a bracket or a quotation mark of Chinese and Japanese text.
/// `FOLLOWER` is a letter that belongs to the one before it: a small kana, a long vowel or an iteration mark.
/// `HALF_EMPTY` is a closing bracket with its ink in the left half.
enum Letter : uint8_t { SPACE = 1, NEWLINE = 2, LETTER = 4, BOX = 8, OPENING = 16, CLOSING = 32, MARK = 64, FOLLOWER = 128, HALF_EMPTY = MARK | FOLLOWER };
/// The numbers of `object` in core/src/host.rs.
enum Object : uint32_t { OBJECT_BOX = 1, OBJECT_OPENING = 2, OBJECT_BITS = 7 };
/// The numbers of `hold` there.
enum Hold : uint32_t { HOLD_INSIDE = 2048, HOLD_BEFORE = 4096 };
/// What content does past its end.
enum Edge : uint32_t { EDGE_NONE = 0, EDGE_STRETCH = 1, EDGE_BOUNCE = 2 };

/// Closing brackets with their ink in the left half: at the end of a line `text-spacing-trim` can take the other half away.
/// Chrome leaves commas and stops as they are.
bool is_half_empty(char32_t c) {
	static constexpr char32_t CLOSE[] = U"\u3009\u300B\u300D\u300F\u3011\u3015\u3017\u3019\uFF09\uFF3D\uFF5D\uFF60";
	return c >= 0x3009 && std::binary_search(std::begin(CLOSE), std::end(CLOSE) - 1, c);
}

bool is_follower(char32_t c) {
	if (c < 0x3005 || c > 0xFF70 || (c > 0x31FF && c < 0xFF67)) {
		return false;
	}
	static constexpr char32_t SMALL[] = U"\u3005\u303B\u3041\u3043\u3045\u3047\u3049\u3063\u3083\u3085\u3087\u308E\u3095\u3096\u309D\u309E\u30A1\u30A3\u30A5\u30A7\u30A9\u30C3\u30E3\u30E5\u30E7\u30EE\u30F5\u30F6\u30FC\u30FD\u30FE";
	return c >= 0x31F0 || std::binary_search(std::begin(SMALL), std::end(SMALL) - 1, c);
}

/// `LETTER` covers what `word-break` calls letters: also digits, ideographs, kana and Hangul.
uint8_t letter_of(char32_t c) {
	if (c == '\n') {
		return NEWLINE;
	}
	if (c == ' ') {
		return SPACE;
	}
	const auto in = [c](char32_t from, char32_t to) { return c >= from && c <= to; };
	const bool letter = in('0', '9') || in('A', 'Z') || in('a', 'z') || in(0xC0, 0x1FFF) || in(0x3005, 0x3007) || c == 0x303B || in(0x3041, 0x309F) || in(0x30A1, 0x30FA) || in(0x30FC, 0x4DBF) || in(0x4E00, 0xA4CF) || in(0xAC00, 0xD7FF) || in(0xF900, 0xFAFF) || in(0xFF10, 0xFF19) || in(0xFF21, 0xFF3A) || in(0xFF41, 0xFF5A) || in(0xFF66, 0xFFDC) || in(0x20000, 0x3FFFF);
	if (letter) {
		return is_follower(c) ? LETTER | FOLLOWER : LETTER;
	}
	const bool mark = in(0x3001, 0x3003) || in(0x3008, 0x3011) || in(0x3014, 0x301F) || c == 0x30FB || in(0xFF01, 0xFF0F) || in(0xFF1A, 0xFF20) || in(0xFF3B, 0xFF40) || in(0xFF5B, 0xFF65);
	return mark ? (is_half_empty(c) ? HALF_EMPTY : MARK) : 0;
}

/// The rules of `line-break` are a part of the language for ICU, which gives the places where a line can end.
String with_line_break(const String &language, uint32_t bits) {
	const char *rule = (bits & 256) != 0 ? "loose" : ((bits & 512) != 0 ? "normal" : ((bits & 1024) != 0 ? "strict" : nullptr));
	return rule == nullptr ? language : (language.is_empty() ? String("und") : language) + String("-u-lb-") + String(rule);
}

/// Chinese shares its quotation marks, dashes and dots with other languages. The letters next to one tell what it is.
bool is_shared_mark(const String &text, int64_t at) {
	const auto wide = [&](int64_t i) { return i >= 0 && i < text.length() && text[i] >= 0x2E80; };
	return text[at] >= 0x2014 && text[at] <= 0x2026 && (wide(at - 1) || wide(at + 1));
}

double now() {
	const auto time = std::chrono::steady_clock::now().time_since_epoch();
	return std::chrono::duration<double, std::milli>(time).count();
}

/// `MouseEvent.buttons` from the mask of Godot, which has the side buttons four places further.
uint32_t buttons_of(int64_t mask) {
	return uint32_t((mask & 7) | (mask >> 4 & 24));
}

/// The place of one button in it, or 0 for the wheel.
uint32_t button_bit(MouseButton button) {
	return buttons_of(int64_t(1) << (int64_t(button) - 1));
}

uint32_t modifiers_of(const Ref<InputEventWithModifiers> &event) {
	return (event->is_alt_pressed() ? 1 : 0) | (event->is_ctrl_pressed() ? 2 : 0) | (event->is_meta_pressed() ? 4 : 0) | (event->is_shift_pressed() ? 8 : 0);
}

String to_text(const uint8_t *data, size_t length) {
	return String::utf8(reinterpret_cast<const char *>(data), int64_t(length));
}

const uint8_t *utf8_of(const CharString &text) {
	return reinterpret_cast<const uint8_t *>(text.get_data());
}

/// Copies what fits and returns the whole length.
template <typename T, typename S>
size_t copy_out(const S *from, size_t count, T *out, size_t capacity) {
	for (size_t i = 0; i < MIN(count, capacity); i++) {
		out[i] = T(from[i]);
	}
	return count;
}

/// The numbers of the boxes that `read` gives. It fills at most as many as it is told, and returns how many there are.
template <typename F>
PackedFloat32Array numbers_of(F &&read) {
	std::vector<std::array<float, 4>> rects(16);
	size_t count = read(reinterpret_cast<float(*)[4]>(rects.data()), rects.size());
	if (count > rects.size()) {
		rects.resize(count);
		count = read(reinterpret_cast<float(*)[4]>(rects.data()), rects.size());
	}
	PackedFloat32Array out;
	for (size_t i = 0; i < count; i++) {
		for (const float number : rects[i]) {
			out.push_back(number);
		}
	}
	return out;
}

/// Without a clipboard there is one warning, and no error for every key.
bool has_clipboard() {
	const bool there = DisplayServer::get_singleton()->has_feature(DisplayServer::FEATURE_CLIPBOARD);
	static bool warned = false;
	if (!there && !warned) {
		warned = true;
		WARN_PRINT("This display has no clipboard, so copy, cut and paste do nothing.");
	}
	return there;
}

} // namespace

/// Exact advance of a line. `shaped_text_get_size` rounds up to whole pixels.
float CssSurface::advance(const RID &shaped) const {
	const Vector2i range = ts->shaped_text_get_range(shaped);
	if (range.x >= range.y) {
		return 0.0f;
	}
	const Vector2 first = ts->shaped_text_get_grapheme_bounds(shaped, range.x);
	// At a boundary Godot returns the glyph that ends there, but nothing for one without a picture, such as a line break.
	Vector2 last;
	for (int64_t end = range.y; end > range.x && last == Vector2(); end--) {
		last = ts->shaped_text_get_grapheme_bounds(shaped, end);
	}
	return float(MAX(first.y, last.y));
}

void CssSurface::free_item_rids(const Item &item) {
	RenderingServer *rs = RenderingServer::get_singleton();
	for (const RID &rid : { item.content, item.cut, item.rid, item.mask }) {
		if (rid.is_valid()) {
			rs->free_rid(rid);
		}
	}
	for (const auto &[texture, size] : item.moving) {
		if (texture.is_valid()) {
			rs->free_rid(texture);
		}
	}
}

VgcssHost CssSurface::make_host() {
	VgcssHost host = {};
	host.user = this;
	host.font = [](void *u, const uint8_t *name, size_t length, uint16_t weight, bool italic, const uint8_t *language, size_t language_length) -> uint32_t {
		return self(u)->fonts->open(to_text(name, length), weight, italic, to_text(language, language_length));
	};
	host.font_metrics = [](void *u, uint32_t font, float size, float *out) {
		const Vector2 metrics = self(u)->fonts->metrics(font) * size;
		out[0] = metrics.x;
		out[1] = metrics.y;
	};
	host.shape = [](void *u, const VgcssRun *runs, size_t count, float *width) -> uint32_t {
		return self(u)->shape(runs, count, width);
	};
	host.wrap = [](void *u, uint32_t id, float width, uint32_t flags, VgcssSeg *out, size_t capacity) -> size_t {
		return self(u)->wrap(id, width, flags, out, capacity);
	};
	host.free_paragraph = [](void *u, uint32_t id) {
		CssSurface *s = self(u);
		if (s->old_paragraphs.size() < MOST_WAITING_TEXTS) {
			s->old_paragraphs.push_back(id);
		} else {
			s->free_paragraph(id);
		}
	};
	host.new_item = [](void *u) -> uint32_t {
		CssSurface *s = self(u);
		uint32_t id;
		if (s->free_items.empty()) {
			id = uint32_t(s->items.size());
			s->items.emplace_back();
		} else {
			id = s->free_items.back();
			s->free_items.pop_back();
		}
		s->items[id].rid = RenderingServer::get_singleton()->canvas_item_create();
		s->items[id].hidden = false;
		return id;
	};
	host.free_item = [](void *u, uint32_t id) {
		self(u)->changed = true;
		self(u)->drop_item(id);
	};
	host.update_item = [](void *u, uint32_t id, const VgcssItemState *state) {
		self(u)->changed = true;
		self(u)->update_item(id, *state);
	};
	host.show_item = [](void *u, uint32_t id, bool shows) {
		self(u)->changed = true;
		Item &item = self(u)->items[id];
		item.hidden = !shows;
		for (const RID &rid : { item.rid, item.mask }) {
			if (rid.is_valid()) {
				RenderingServer::get_singleton()->canvas_item_set_visible(rid, shows);
			}
		}
	};
	host.clear_item = [](void *u, uint32_t id) {
		CssSurface *s = self(u);
		// What an item draws comes after this.
		s->changed = true;
		RenderingServer *rs = RenderingServer::get_singleton();
		rs->canvas_item_clear(s->items[id].rid);
		if (s->items[id].content.is_valid()) {
			rs->canvas_item_clear(s->items[id].content);
			// Clearing an item also switches its clip off.
			rs->canvas_item_set_clip(s->items[id].content, true);
		}
		for (const RID &group : { s->items[id].mask, s->items[id].cut }) {
			if (group.is_valid()) {
				rs->canvas_item_clear(group);
			}
		}
		s->items[id].moving_used = 0;
		s->items[id].blurred.clear();
	};
	host.draw_box = [](void *u, uint32_t id, const VgcssBox *box) { self(u)->draw_box(id, *box); };
	host.draw_text = [](void *u, uint32_t id, uint32_t segment, float x, float baseline, const VgcssRgba *color) {
		self(u)->draw_text(id, segment, Vector2(x, baseline), to_color(*color));
	};
	host.draw_rect = [](void *u, uint32_t id, const float *r, const VgcssRgba *color) {
		RenderingServer::get_singleton()->canvas_item_add_rect(self(u)->canvas_of(id), Rect2(r[0], r[1], r[2], r[3]), to_color(*color));
	};
	host.draw_polygon = [](void *u, uint32_t id, const float (*corners)[2], size_t count, const VgcssRgba *color) {
		PackedVector2Array points;
		for (size_t i = 0; i < count; i++) {
			const Vector2 point(corners[i][0], corners[i][1]);
			// Godot cannot fill a shape that has the same corner twice.
			if (points.is_empty() || !points[points.size() - 1].is_equal_approx(point)) {
				points.push_back(point);
			}
		}
		PackedColorArray colors;
		colors.push_back(to_color(*color));
		if (points.size() > 2) {
			RenderingServer::get_singleton()->canvas_item_add_polygon(self(u)->items[id].rid, points, colors);
		}
	};
	host.caret_x = [](void *u, uint32_t id, uint32_t character) -> float { return self(u)->caret_x(id, character); };
	host.hit_char = [](void *u, uint32_t id, float x) -> uint32_t { return self(u)->hit_char(id, x); };
	host.breaks = [](void *u, const uint8_t *data, size_t length, bool words, uint32_t *out, size_t capacity) -> size_t {
		const String text = to_text(data, length);
		const Ref<TextServer> &server = self(u)->ts;
		const PackedInt32Array list = words ? server->string_get_word_breaks(text) : server->string_get_character_breaks(text);
		return copy_out(list.ptr(), size_t(list.size()), out, capacity);
	};
	host.hit_whole = [](void *u, uint32_t id, uint32_t count, float x) -> uint32_t { return self(u)->hit_whole(id, count, x); };
	host.selection = [](void *u, uint32_t id, uint32_t start, uint32_t end, float (*out)[2], size_t capacity) -> size_t {
		const std::vector<std::array<float, 2>> spans = self(u)->selection_of(id, start, end);
		for (size_t i = 0; i < MIN(spans.size(), capacity); i++) {
			std::copy_n(spans[i].data(), 2, out[i]);
		}
		return spans.size();
	};
	host.clipboard_get = [](void *, uint8_t *out, size_t capacity) -> size_t {
		if (!has_clipboard()) {
			return 0;
		}
		const CharString text = DisplayServer::get_singleton()->clipboard_get().utf8();
		return copy_out(utf8_of(text), size_t(text.length()), out, capacity);
	};
	host.clipboard_set = [](void *, const uint8_t *data, size_t length) {
		if (has_clipboard()) {
			DisplayServer::get_singleton()->clipboard_set(to_text(data, length));
		}
	};
	host.text_input = [](void *u, const VgcssTextInput *input) { self(u)->text_input(*input); };
	host.draw_picture = [](void *u, uint32_t id, uint32_t element, const float *r, const float *p, const float (*radius)[2]) {
		if (const Ref<Texture2D> *texture = self(u)->pictures.getptr(element)) {
			self(u)->draw_picture(id, *texture, Rect2(r[0], r[1], r[2], r[3]), Rect2(p[0], p[1], p[2], p[3]), radius);
		}
	};
	host.draw_mesh = [](void *u, uint32_t id, const float (*points)[2], const VgcssRgba *colors, size_t count) {
		PackedVector2Array places;
		PackedColorArray tones;
		PackedInt32Array indices;
		places.resize(int64_t(count));
		tones.resize(int64_t(count));
		indices.resize(int64_t(count));
		for (size_t i = 0; i < count; i++) {
			places.set(int64_t(i), Vector2(points[i][0], points[i][1]));
			tones.set(int64_t(i), to_color(colors[i]));
			indices.set(int64_t(i), int32_t(i));
		}
		RenderingServer::get_singleton()->canvas_item_add_triangle_array(self(u)->items[id].canvas(), indices, places, tones);
	};
	host.draw_vector = [](void *u, uint32_t id, const uint8_t *data, size_t length, const float *r, const VgcssRgba *tone, bool moves) {
		const Color color = tone ? to_color(*tone) : Color();
		const Rect2 rect(r[0], r[1], r[2], r[3]);
		Item &item = self(u)->items[id];
		if (!moves) {
			self(u)->shapes.draw_vector(item.canvas(), rect, to_text(data, length), tone ? &color : nullptr);
			return;
		}
		if (item.moving_used == item.moving.size()) {
			item.moving.emplace_back();
		}
		self(u)->shapes.draw_moving(item.canvas(), rect, to_text(data, length), tone ? &color : nullptr, item.moving[item.moving_used++]);
	};
	host.pick_color = [](void *u, uint32_t element, const uint8_t *data, size_t length) { self(u)->pick_color(element, to_text(data, length)); };
	host.cut = [](void *u, uint32_t segment, float width, bool keep_one) -> float { return self(u)->cut_segment(segment, width, keep_one); };
	host.mask = [](void *u, uint32_t id, uint32_t part) {
		Item &item = self(u)->items[id];
		const bool there = (part == 1 && item.mask.is_valid()) || (part == 2 && item.cut.is_valid()) || (part == 3 && item.content.is_valid());
		item.part = there ? part : 0;
	};
	host.draw_blurred = [](void *u, uint32_t id, uint32_t element, float blur, const VgcssBox *box, const float *r, const float *p, const float (*radius)[2]) {
		Blurs::Look look;
		look.blur = blur;
		look.ratio = self(u)->pixel_ratio;
		look.box = *box;
		look.rect = Rect2(r[0], r[1], r[2], r[3]);
		look.part = Rect2(p[0], p[1], p[2], p[3]);
		std::copy_n(&radius[0][0], 8, &look.radius[0][0]);
		self(u)->draw_blurred(id, element, look);
	};
	host.let_go = [](void *u, uint32_t element) { self(u)->gone.push_back(element); };
	return host;
}

CssSurface::CssSurface() :
		texts(IDLE_TEXT_BYTES) {
	ts = TextServerManager::get_singleton()->get_primary_interface();
	fonts = std::make_unique<Fonts>(ts);
	// Index 0 of every pool means "none".
	paragraphs.resize(1);
	segments.resize(1);
	items.resize(1);
	RenderingServer *rs = RenderingServer::get_singleton();
	window = rs->canvas_item_create();
	rs->canvas_item_set_parent(window, get_canvas_item());
	rs->canvas_item_set_clip(window, true);
	const VgcssHost host = make_host();
	engine = vgcss_new(&host);
	const OS *os = OS::get_singleton();
	vgcss_set_android_keyboard(engine, os->has_feature("android"));
	vgcss_set_edge_effect(engine, os->has_feature("android") ? EDGE_STRETCH : os->has_feature("ios") ? EDGE_BOUNCE : EDGE_NONE);
	set_focus_mode(FOCUS_ALL);
}

CssSurface::~CssSurface() {
	for (uint32_t id = 1; id < paragraphs.size(); id++) {
		if (paragraphs[id].text) {
			free_paragraph(id);
		}
	}
	for (const Item &item : items) {
		free_item_rids(item);
	}
	RenderingServer::get_singleton()->free_rid(window);
	vgcss_free(engine);
}

// ---------------------------------------------------------------- fonts, text

void CssSurface::add_font(const String &family, const PackedByteArray &data, const String &unicode_range) {
	fonts->add_face(family, data, unicode_range);
	texts.clear();
}

void CssSurface::add_font_file(const String &family, const String &path, const String &unicode_range) {
	fonts->add_face_at(family, path, unicode_range);
	texts.clear();
}

/// Languages with a comma between them.
void CssSurface::warm_fonts(const String &languages) {
	fonts->warm(languages.split(",", false));
}

/// The order is that of the bits in `features` of core/src/host.rs.
Dictionary CssSurface::opentype_features(uint32_t bits) const {
	static const char *const TAGS[] = { "tnum", "pnum", "lnum", "onum", "zero", "frac", "afrc", "ordn" };
	Dictionary out;
	for (size_t i = 0; i < std::size(TAGS); i++) {
		if (bits & (1u << i)) {
			out[ts->name_to_tag(TAGS[i])] = 1;
		}
	}
	return out;
}

uint32_t CssSurface::add_segment(const Segment &segment) {
	if (free_segments.empty()) {
		segments.push_back(segment);
		return uint32_t(segments.size() - 1);
	}
	const uint32_t id = free_segments.back();
	free_segments.pop_back();
	segments[id] = segment;
	return id;
}

void CssSurface::drop_segments(TextUse &use) {
	for (const uint32_t id : use.segments) {
		if (segments[id].owned) {
			ts->free_rid(segments[id].shaped);
		}
		segments[id] = Segment();
		free_segments.push_back(id);
	}
	use.segments.clear();
	use.lines.reset();
}

/// Everything that the shape of a text depends on, apart from the fonts themselves and the screen.
std::string CssSurface::key_of(const VgcssRun *runs, size_t count) const {
	std::string key;
	const auto put = [&](const auto &value) { key.append(reinterpret_cast<const char *>(&value), sizeof(value)); };
	for (size_t i = 0; i < count; i++) {
		const VgcssRun &run = runs[i];
		put(run.length);
		put(run.font);
		// A character that no file has adds a system font to the list, and other characters can then come from it too.
		put(run.length == 0 ? size_t(0) : fonts->files_of(run.font));
		put(run.size);
		put(run.letter_spacing);
		put(run.length == 0 ? run.width : 0.0f);
		put(run.features);
		key.append(reinterpret_cast<const char *>(run.text), run.length);
	}
	return key;
}

uint32_t CssSurface::shape(const VgcssRun *runs, size_t count, float *width) {
	uint32_t id;
	if (free_paragraphs.empty()) {
		id = uint32_t(paragraphs.size());
		paragraphs.emplace_back();
	} else {
		id = free_paragraphs.back();
		free_paragraphs.pop_back();
	}
	std::string key = key_of(runs, count);
	Texts::Use text = texts.find(key);
	if (!text) {
		text = texts.add(std::move(key), ts.ptr());
		shape_text(text->value, runs, count);
	}
	*width = text->value.natural;
	paragraphs[id].text = std::move(text);
	return id;
}

void CssSurface::shape_text(Paragraph &paragraph, const VgcssRun *runs, size_t count) {
	paragraph.shaped = ts->create_shaped_text();
	fonts->set_drawing(false);
	std::vector<Fonts::Part> parts;
	// The place, and the end of the last run that is no edge.
	int64_t at = 0, content = 0;
	const bool edges = std::any_of(runs, runs + count, [](const VgcssRun &run) { return run.length == 0 && (run.features & OBJECT_BITS) != OBJECT_BOX; });
	for (size_t i = 0; i < count; i++) {
		const VgcssRun &run = runs[i];
		Paragraph::RunInfo info;
		info.start = at;
		info.size = run.size;
		info.holds = (run.features & HOLD_INSIDE) != 0;
		const uint32_t object = run.features & OBJECT_BITS;
		if (run.length == 0) {
			info.object = true;
			info.length = 1;
			info.width = run.width;
			paragraph.letters.push_back(object == OBJECT_BOX ? BOX : (object == OBJECT_OPENING ? OPENING : CLOSING));
			ts->shaped_text_add_object(paragraph.shaped, int64_t(i), Vector2(run.width, 1.0), INLINE_ALIGNMENT_CENTER, 1);
			if (edges && object == OBJECT_BOX) {
				paragraph.pieces.emplace_back();
			}
		} else {
			const String text = String::utf8(reinterpret_cast<const char *>(run.text), int64_t(run.length));
			const Fonts::Cut cut = fonts->cut_for(run.size);
			info.length = text.length();
			for (int64_t c = 0; c < info.length; c++) {
				paragraph.letters.push_back(is_shared_mark(text, c) ? MARK : letter_of(text[c]));
				paragraph.plain = paragraph.plain && is_plain(text[c]);
			}
			info.scale = run.size / float(cut.shaped);
			info.dense = cut.dense;
			info.letter_spacing = run.letter_spacing;
			paragraph.breaks = paragraph.breaks || text.contains("\n");
			const String language = with_line_break(fonts->language(run.font), run.features);
			parts.clear();
			fonts->split(run.font, run.size, text, parts);
			for (const Fonts::Part &part : parts) {
				const String own = parts.size() == 1 ? text : text.substr(part.start, part.length);
				ts->shaped_text_add_string(paragraph.shaped, own, part.chain, cut.shaped, opentype_features(run.features), language);
				if (edges) {
					paragraph.pieces.push_back({ own, part.chain, cut.shaped, language });
				}
				fonts->expect(part, text, cut);
			}
		}
		if ((run.features & HOLD_BEFORE) != 0) {
			paragraph.held.emplace_back(content, at);
		}
		if ((run.features & HOLD_INSIDE) != 0 && info.length > 1) {
			paragraph.held.emplace_back(at + 1, at + info.length - 1);
		}
		at += info.length;
		if (run.length > 0 || object == OBJECT_BOX) {
			content = at;
		}
		paragraph.runs.push_back(info);
	}
	if (count == 1 && !paragraph.runs[0].object) {
		Paragraph::RunInfo &info = paragraph.runs[0];
		info.width = advance(paragraph.shaped) * info.scale + info.letter_spacing * float(info.length);
	} else {
		for (Paragraph::RunInfo &info : paragraph.runs) {
			if (!info.object) {
				const RID part = ts->shaped_text_substr(paragraph.shaped, info.start, info.length);
				info.width = advance(part) * info.scale + info.letter_spacing * float(info.length);
				ts->free_rid(part);
			}
		}
	}
	for (const Paragraph::RunInfo &info : paragraph.runs) {
		paragraph.natural += info.width;
	}
}

/// Distance of a character from the start of the paragraph, in CSS pixels.
float CssSurface::place_in(const Paragraph &paragraph, int64_t at) const {
	float x = 0.0f;
	for (const Paragraph::RunInfo &run : paragraph.runs) {
		if (at >= run.start + run.length) {
			x += run.width;
			continue;
		}
		if (at > run.start) {
			float inside = 0.0f;
			for (const Vector2 &part : ts->shaped_text_get_selection(paragraph.shaped, run.start, at)) {
				inside += Math::abs(part.y - part.x);
			}
			x += inside * run.scale + run.letter_spacing * float(at - run.start);
		}
		break;
	}
	return x;
}

/// Godot knows the rules of the languages, so it gives the places where a line can end: with a width of almost
/// nothing it breaks at each of them.
PackedInt32Array CssSurface::line_ends(Paragraph &paragraph) const {
	const auto ask = [&](RID shaped) {
		return ts->shaped_text_get_line_breaks(shaped, 0.01, 0, TextServer::BREAK_MANDATORY | TextServer::BREAK_WORD_BOUND);
	};
	if (paragraph.pieces.empty()) {
		if (!paragraph.plain && !paragraph.whole.is_valid()) {
			// `shaped_text_duplicate` rounds the widths.
			paragraph.whole = ts->shaped_text_substr(paragraph.shaped, 0, int64_t(paragraph.letters.size()));
		}
		return ask(paragraph.shaped);
	}
	const RID plain = ts->create_shaped_text();
	for (size_t i = 0; i < paragraph.pieces.size(); i++) {
		const Paragraph::Piece &piece = paragraph.pieces[i];
		if (piece.text.is_empty()) {
			ts->shaped_text_add_object(plain, int64_t(i), Vector2(1.0, 1.0), INLINE_ALIGNMENT_CENTER, 1);
		} else {
			ts->shaped_text_add_string(plain, piece.text, piece.chain, piece.size, Dictionary(), piece.language);
		}
	}
	PackedInt32Array ranges = ask(plain);
	ts->free_rid(plain);
	// Back to the places with the edges: a closing edge stays at the end of the line, and an opening one goes to the next.
	const std::vector<uint8_t> &letters = paragraph.letters;
	std::vector<int32_t> ends = { 0 };
	for (size_t at = 0; at < letters.size(); at++) {
		if ((letters[at] & CLOSING) != 0) {
			ends.back() = int32_t(at) + 1;
		} else if ((letters[at] & OPENING) == 0) {
			ends.push_back(int32_t(at) + 1);
		}
	}
	for (int64_t i = 0; i < ranges.size(); i++) {
		ranges.set(i, ends[size_t(MIN(int64_t(ranges[i]), int64_t(ends.size()) - 1))]);
	}
	return ranges;
}

bool CssSurface::Paragraph::is_held(int64_t at) const {
	if (held.empty() || (letters[size_t(at - 1)] & NEWLINE) != 0) {
		// A line break ends a line in any case.
		return false;
	}
	// The element of the first space decides, because the line ends before the spaces.
	int64_t end = at;
	while (end > 0 && (letters[size_t(end - 1)] & (SPACE | OPENING | CLOSING)) != 0) {
		end--;
	}
	at = end > 0 && (letters[size_t(end - 1)] & NEWLINE) == 0 ? end : at;
	const auto next = std::upper_bound(held.begin(), held.end(), at, [](int64_t place, const std::pair<int64_t, int64_t> &range) { return place < range.first; });
	return next != held.begin() && at <= (next - 1)->second;
}

/// Half of the punctuation mark that ends there, if it is one that is empty on its right.
float CssSurface::spare_at(const Paragraph &paragraph, int64_t end) const {
	int64_t at = end - 1;
	while (at >= 0 && (paragraph.letters[size_t(at)] & (OPENING | CLOSING)) != 0) {
		at--;
	}
	if (at < 0 || (paragraph.letters[size_t(at)] & HALF_EMPTY) != HALF_EMPTY) {
		return 0.0f;
	}
	for (const Paragraph::RunInfo &run : paragraph.runs) {
		if (at < run.start + run.length) {
			// Some fonts have narrow ones, and there is nothing to take away. Chrome leaves texts that do not wrap.
			const float width = place_in(paragraph, at + 1) - place_in(paragraph, at) - run.letter_spacing;
			return !run.holds && width > 0.95f * run.size ? 0.5f * run.size : 0.0f;
		}
	}
	return 0.0f;
}

/// What a line gives away so that it fits into `limit`.
float CssSurface::given_away(const Paragraph &paragraph, const std::pair<int64_t, int64_t> &line, float limit) const {
	const float spare = spare_at(paragraph, line.second);
	if (spare == 0.0f) {
		// Nearly every line. To ask for the width costs more than all the rest here.
		return 0.0f;
	}
	const float width = place_in(paragraph, line.second) - place_in(paragraph, line.first);
	return width > limit && width - spare <= limit ? spare : 0.0f;
}

/// Everything else about lines is decided here, in CSS pixels.
void CssSurface::find_stops(Paragraph &paragraph, uint32_t flags) const {
	const uint32_t mode = flags & (vgcss::WRAP_BREAK_ALL | vgcss::WRAP_KEEP_ALL);
	if (paragraph.stops_for == mode) {
		return;
	}
	paragraph.stops_for = mode;
	paragraph.stops.clear();
	const std::vector<uint8_t> &letters = paragraph.letters;
	const int64_t length = int64_t(letters.size());
	const auto inside_word = [&](int64_t at) {
		return at > 0 && at < length && (letters[size_t(at - 1)] & letters[size_t(at)] & LETTER) != 0;
	};
	const auto add = [&](int64_t next) {
		Paragraph::Stop stop;
		stop.next = next;
		stop.hard = (letters[size_t(next - 1)] & NEWLINE) != 0;
		stop.end = next;
		const int64_t least = paragraph.stops.empty() ? 0 : paragraph.stops.back().next;
		while (stop.end > least && (letters[size_t(stop.end - 1)] & (SPACE | NEWLINE)) != 0) {
			stop.end--;
		}
		stop.next_x = place_in(paragraph, next);
		stop.end_x = stop.end == next ? stop.next_x : place_in(paragraph, stop.end);
		stop.spare = spare_at(paragraph, stop.end);
		paragraph.stops.push_back(stop);
	};
	const PackedInt32Array ranges = line_ends(paragraph);
	std::vector<int64_t> found;
	paragraph.kept.clear();
	int64_t from = 0;
	for (int64_t r = 1; r < ranges.size(); r += 2) {
		const int64_t next = ranges[r];
		if (next <= from) {
			continue;
		}
		if (mode == vgcss::WRAP_BREAK_ALL) {
			for (int64_t at = ts->shaped_text_next_character_pos(paragraph.shaped, from); at > from && at < next; at = ts->shaped_text_next_character_pos(paragraph.shaped, at)) {
				if (inside_word(at)) {
					found.push_back(at);
				}
				from = at;
			}
		}
		if (mode != vgcss::WRAP_KEEP_ALL || !inside_word(next)) {
			found.push_back(next);
		} else {
			paragraph.kept.push_back(next);
		}
		from = next;
	}
	// Godot breaks only at texts. A line can also end before and after a box, in browsers even next to a comma or a bracket.
	int64_t left = -1;
	for (int64_t right = 0; right < length; right++) {
		const uint8_t after = letters[size_t(right)];
		if ((after & (OPENING | CLOSING)) != 0) {
			continue;
		}
		const uint8_t before = left < 0 ? uint8_t(NEWLINE) : letters[size_t(left)];
		if (((before | after) & BOX) != 0 && (before & NEWLINE) == 0 && (after & (SPACE | NEWLINE)) == 0) {
			int64_t at = left + 1;
			while ((letters[size_t(at)] & CLOSING) != 0) {
				at++;
			}
			found.push_back(at);
		}
		left = right;
	}
	std::sort(found.begin(), found.end());
	found.erase(std::unique(found.begin(), found.end()), found.end());
	if (!paragraph.held.empty()) {
		const auto held = [&](int64_t at) { return paragraph.is_held(at); };
		found.erase(std::remove_if(found.begin(), found.end(), held), found.end());
		paragraph.kept.erase(std::remove_if(paragraph.kept.begin(), paragraph.kept.end(), held), paragraph.kept.end());
	}
	for (const int64_t at : found) {
		add(at);
	}
	if (length > 0 && (paragraph.stops.empty() || paragraph.stops.back().next < length)) {
		add(length);
	}
}

/// `keep-all` and `anywhere` together break a long text at any character. Browsers then even begin a line with a comma.
/// Here such a line ends earlier, at a place where the rules of the language let it end without `keep-all`.
int64_t CssSurface::place_for_mark(const Paragraph &paragraph, int64_t from, int64_t to) const {
	const std::vector<uint8_t> &letters = paragraph.letters;
	int64_t left = to - 1, right = to;
	while (left > from && (letters[size_t(left)] & (OPENING | CLOSING)) != 0) {
		left--;
	}
	while (right + 1 < int64_t(letters.size()) && (letters[size_t(right)] & (OPENING | CLOSING)) != 0) {
		right++;
	}
	if (((letters[size_t(left)] | letters[size_t(right)]) & MARK) == 0 && (letters[size_t(right)] & FOLLOWER) == 0) {
		return to;
	}
	const auto next = std::upper_bound(paragraph.kept.begin(), paragraph.kept.end(), to);
	return next != paragraph.kept.begin() && *(next - 1) > from ? *(next - 1) : to;
}

/// Fills each line as far as it goes. A line is its first character and the end without white space.
void CssSurface::greedy_lines(const Paragraph &paragraph, float limit, uint32_t flags, std::vector<std::pair<int64_t, int64_t>> &out) const {
	const std::vector<Paragraph::Stop> &stops = paragraph.stops;
	const float room = limit + 0.01f;
	int64_t from = 0;
	float from_x = 0.0f;
	size_t next = 0;
	out.clear();
	while (next < stops.size()) {
		size_t last = SIZE_MAX;
		for (size_t i = next; i < stops.size() && stops[i].end_x - stops[i].spare - from_x <= room; i++) {
			last = i;
			if (stops[i].hard) {
				break;
			}
		}
		if (last == SIZE_MAX) {
			last = next;
			if ((flags & vgcss::WRAP_ANYWHERE) != 0) {
				// Not even one word fits: break it where the line is full, but after one character at least.
				int64_t to = ts->shaped_text_next_character_pos(paragraph.shaped, from);
				float to_x = place_in(paragraph, to);
				// The last place where `white-space` lets the line end.
				int64_t good = 0;
				float good_x = 0.0f;
				while (to > from && to < stops[next].end) {
					const int64_t after = ts->shaped_text_next_character_pos(paragraph.shaped, to);
					const float after_x = after > to ? place_in(paragraph, after) : INFINITY;
					if (!paragraph.is_held(to)) {
						good = to;
						good_x = to_x;
					}
					if (after_x - from_x > room && good > from) {
						to = good;
						to_x = good_x;
						const int64_t better = place_for_mark(paragraph, from, to);
						if (better != to) {
							to = better;
							to_x = place_in(paragraph, to);
						}
						out.emplace_back(from, to);
						from = to;
						from_x = to_x;
						last = SIZE_MAX;
						break;
					}
					to = after;
					to_x = after_x;
				}
				if (last == SIZE_MAX) {
					continue;
				}
			}
		}
		out.emplace_back(from, stops[last].end);
		from = stops[last].next;
		from_x = stops[last].next_x;
		next = last + 1;
	}
}

void CssSurface::choose_lines(const Paragraph &paragraph, float limit, uint32_t flags, std::vector<std::pair<int64_t, int64_t>> &out) const {
	greedy_lines(paragraph, limit, flags, out);
	const size_t count = out.size();
	if ((flags & vgcss::WRAP_BALANCE) == 0 || count < 2 || count > BALANCED_LINES || std::isinf(limit)) {
		return;
	}
	// The narrowest width that needs no more lines.
	float low = 0.0f, high = limit;
	std::vector<std::pair<int64_t, int64_t>> lines;
	while (high - low > 0.25f) {
		const float middle = 0.5f * (low + high);
		greedy_lines(paragraph, middle, flags & ~vgcss::WRAP_ANYWHERE, lines);
		bool fits = lines.size() <= count;
		for (size_t i = 0; fits && i < lines.size(); i++) {
			const float wide = place_in(paragraph, lines[i].second) - place_in(paragraph, lines[i].first);
			fits = wide <= middle + 0.02f || wide - given_away(paragraph, lines[i], middle + 0.02f) <= middle + 0.02f;
		}
		if (fits) {
			high = middle;
			out = lines;
		} else {
			low = middle;
		}
	}
}

void CssSurface::Lines::forget_texts() {
	for (const RID &text : shaped) {
		if (text.is_valid()) {
			ts->free_rid(text);
		}
	}
	shaped.clear();
}

CssSurface::Paragraph::~Paragraph() {
	wraps.clear();
	ts->free_rid(shaped);
	if (whole.is_valid()) {
		ts->free_rid(whole);
	}
}

size_t CssSurface::Paragraph::bytes() const {
	size_t texts = whole.is_valid() ? 2 : 1;
	size_t characters = texts * letters.size();
	for (const std::shared_ptr<Lines> &lines : wraps) {
		for (size_t i = 0; i < lines->shaped.size(); i++) {
			if (lines->shaped[i].is_valid()) {
				characters += lines->parts[i].end - lines->parts[i].start;
				texts++;
			}
		}
	}
	return sizeof(Paragraph) + texts * TEXT_BYTES + characters * CHARACTER_BYTES;
}

/// The parts of each line, and their texts where they are needed for the widths.
void CssSurface::break_lines(Paragraph &paragraph, Lines &out) {
	const float width = out.width;
	const uint32_t flags = out.flags;
	const auto emit = [&](size_t line, size_t run, float x, float w, int64_t start, int64_t end) {
		out.parts.push_back({ uint32_t(line), uint32_t(run), x, w, 0, uint32_t(start), uint32_t(end) });
	};
	if (std::isinf(width) && !paragraph.breaks) {
		float x = 0.0f;
		for (size_t i = 0; i < paragraph.runs.size(); i++) {
			const Paragraph::RunInfo &info = paragraph.runs[i];
			emit(0, i, x, info.width, 0, info.length);
			x += info.width;
		}
		return;
	}
	find_stops(paragraph, flags);
	std::vector<std::pair<int64_t, int64_t>> lines;
	choose_lines(paragraph, width, flags, lines);
	if (width == 0.0f && paragraph.plain && paragraph.runs.size() == 1) {
		// Only a question for the longest word, and the places are known: no need for the text of each word.
		size_t stop = 0;
		float from_x = 0.0f;
		int64_t from = 0;
		for (size_t l = 0; l < lines.size(); l++) {
			const auto &[first, last] = lines[l];
			while (stop < paragraph.stops.size() && paragraph.stops[stop].end < last) {
				stop++;
			}
			const bool known = stop < paragraph.stops.size() && paragraph.stops[stop].end == last;
			const float left = first == from ? from_x : place_in(paragraph, first);
			const float right = known ? paragraph.stops[stop].end_x : place_in(paragraph, last);
			// An empty line shows its line break, as below.
			emit(l, 0, 0.0f, MAX(right - left - given_away(paragraph, lines[l], width + 0.01f), 0.0f), first, MAX(last, first + 1));
			from = known ? paragraph.stops[stop].next : last;
			from_x = known ? paragraph.stops[stop].next_x : right;
		}
		return;
	}
	for (size_t l = 0; l < lines.size(); l++) {
		const int64_t first = lines[l].first;
		int64_t last = lines[l].second;
		if ((flags & vgcss::WRAP_KEEP_SPACES) != 0) {
			last = l + 1 < lines.size() ? lines[l + 1].first : int64_t(paragraph.letters.size());
		}
		const float spare = given_away(paragraph, lines[l], width + 0.01f);
		// The end of the last text of the line.
		int64_t mark = lines[l].second;
		while (spare > 0.0f && (paragraph.letters[size_t(mark - 1)] & (OPENING | CLOSING)) != 0) {
			mark--;
		}
		// An empty line shows its line break, so that it has a part and a height.
		last = MAX(last, first + 1);
		float x = 0.0f;
		for (size_t i = 0; i < paragraph.runs.size(); i++) {
			const Paragraph::RunInfo &info = paragraph.runs[i];
			const int64_t from = MAX(first, info.start);
			const int64_t to = MIN(last, info.start + info.length);
			if (from >= to) {
				continue;
			}
			if (info.object) {
				emit(l, i, x, info.width, 0, 1);
				out.shaped.emplace_back();
				x += info.width;
				continue;
			}
			const RID part = ts->shaped_text_substr(paragraph.shaped, from, to - from);
			out.shaped.push_back(part);
			float w = advance(part) * info.scale + info.letter_spacing * float(to - from);
			if (spare > 0.0f && from < mark && mark <= to) {
				w -= spare;
			}
			emit(l, i, x, w, from - info.start, to - info.start);
			x += w;
		}
	}
	if (width == 0.0f) {
		// Only a question for the longest word, here with boxes or several looks.
		out.forget_texts();
	}
}

std::shared_ptr<CssSurface::Lines> CssSurface::lines_for(Paragraph &paragraph, float width, uint32_t flags) {
	if (width >= paragraph.natural && !paragraph.breaks) {
		width = INFINITY;
		flags = 0;
	}
	std::vector<std::shared_ptr<Lines>> &wraps = paragraph.wraps;
	auto place = std::find_if(wraps.begin(), wraps.end(), [&](const std::shared_ptr<Lines> &lines) { return lines->width == width && lines->flags == flags; });
	if (place == wraps.end()) {
		if (wraps.size() == REMEMBERED_WRAPS) {
			wraps.pop_back();
		}
		const std::shared_ptr<Lines> lines = std::make_shared<Lines>(ts.ptr());
		lines->width = width;
		lines->flags = flags;
		// A hyphen at the end of a line gets its width now.
		fonts->set_drawing(false);
		break_lines(paragraph, *lines);
		place = wraps.insert(wraps.end(), lines);
	}
	std::rotate(wraps.begin(), place, place + 1);
	return wraps.front();
}

size_t CssSurface::wrap(uint32_t id, float width, uint32_t flags, VgcssSeg *out, size_t capacity) {
	TextUse &use = paragraphs[id];
	Paragraph &paragraph = use.text->value;
	const std::shared_ptr<Lines> lines = lines_for(paragraph, width, flags & ~vgcss::WRAP_COMMIT);
	const std::vector<VgcssSeg> &parts = lines->parts;
	std::copy_n(parts.begin(), MIN(parts.size(), capacity), out);
	if ((flags & vgcss::WRAP_COMMIT) == 0) {
		return parts.size();
	}
	drop_segments(use);
	const RID source = std::isinf(lines->width) && !paragraph.breaks && paragraph.whole.is_valid() ? paragraph.whole : paragraph.shaped;
	const bool whole = std::isinf(lines->width) && !paragraph.breaks && paragraph.runs.size() == 1;
	if (!whole && lines->shaped.empty()) {
		for (const VgcssSeg &part : parts) {
			const Paragraph::RunInfo &info = paragraph.runs[part.run];
			lines->shaped.push_back(info.object ? RID() : ts->shaped_text_substr(source, info.start + part.start, part.end - part.start));
		}
	}
	for (size_t i = 0; i < parts.size(); i++) {
		const Paragraph::RunInfo &info = paragraph.runs[parts[i].run];
		if (info.object) {
			continue;
		}
		Segment segment;
		segment.shaped = whole ? source : lines->shaped[i];
		segment.scale = info.scale;
		segment.dense = info.dense;
		segment.letter_spacing = info.letter_spacing;
		const uint32_t handle = add_segment(segment);
		use.segments.push_back(handle);
		if (i < capacity) {
			out[i].handle = handle;
		}
	}
	use.lines = lines;
	// The texts of other widths are not needed as long as nobody shows them.
	for (const std::shared_ptr<Lines> &other : paragraph.wraps) {
		if (other.use_count() == 1) {
			other->forget_texts();
		}
	}
	return parts.size();
}

void CssSurface::free_paragraph(uint32_t id) {
	TextUse &use = paragraphs[id];
	drop_segments(use);
	texts.release(use.text);
	use.text.reset();
	free_paragraphs.push_back(id);
}

// ---------------------------------------------------------------------- paint

RID CssSurface::canvas_of(uint32_t item) const {
	return items[item].content.is_valid() ? items[item].content : items[item].rid;
}

/// Hides an item at once. To free it takes longer, so that waits for `sweep`.
void CssSurface::drop_item(uint32_t id) {
	Item &item = items[id];
	// What is in an item that is gone does not show either, and the engine gives the outer one back first.
	if (!items[item.parent].gone) {
		RenderingServer::get_singleton()->canvas_item_set_visible(item.mask.is_valid() ? item.mask : item.rid, false);
	}
	item.gone = true;
	item.blurred.clear();
	old_items.push_back(id);
}

size_t CssSurface::waiting() const {
	return MAX(MAX(old_items.size(), old_paragraphs.size()), vgcss_sweep(engine, 0));
}

/// Frees a part of what is gone, or everything. A page that goes has thousands of items, texts and boxes: the picture
/// without it does not wait until each one is freed.
void CssSurface::sweep(bool everything) {
	const size_t all = waiting();
	if (all == 0) {
		return;
	}
	// With a share of all, there is a limit for what waits when a page changes in each frame.
	const size_t most = everything ? all : MAX(SWEEP_LEAST, all / 16);
	for (size_t i = MIN(most, old_items.size()); i > 0; i--) {
		// The outer one goes first: Godot looks for an item in the list of its parent, one by one.
		const uint32_t id = old_items.front();
		old_items.pop_front();
		free_item_rids(items[id]);
		items[id] = Item();
		free_items.push_back(id);
	}
	for (size_t i = MIN(most, old_paragraphs.size()); i > 0; i--) {
		free_paragraph(old_paragraphs.back());
		old_paragraphs.pop_back();
	}
	vgcss_sweep(engine, most);
}

void CssSurface::work_after_draw() {
	if (gliding) {
		// The script still waits for its turn, so this does too.
		RenderingServer::get_singleton()->connect("frame_post_draw", Callable(this, "_work_after_draw"), CONNECT_ONE_SHOT);
		return;
	}
	work_queued = false;
	paint_late();
	ask_for_backdrops();
	sweep();
}

void CssSurface::godot_draws() {
	if (!gliding) {
		drawn_in = Engine::get_singleton()->get_process_frames();
	}
}

/// Draws and shows a picture in the middle of a frame.
void CssSurface::show_now() {
	RenderingServer *rs = RenderingServer::get_singleton();
	rs->force_draw(true, 0.0);
#ifdef ANDROID_ENABLED
	if (rs->get_current_rendering_method() == "gl_compatibility") {
		// The view of Android shows a picture only after the frame of Godot.
		eglSwapBuffers(eglGetCurrentDisplay(), eglGetCurrentSurface(EGL_DRAW));
	}
#endif
	// What is in the buffer now can be any older picture, and the view will show it after this frame. So Godot draws again, which
	// in its low processor mode takes a change.
	rs->canvas_item_set_light_mask(get_canvas_item(), get_light_mask());
}

/// Whether `show_now` can show a picture before the frame ends.
bool CssSurface::can_show_now() const {
#ifdef WEB_ENABLED
	return false; // A browser shows nothing before the script ends.
#elif defined(IOS_ENABLED)
	// With OpenGL the view of Godot shows its picture itself, after the frame.
	return RenderingServer::get_singleton()->get_current_rendering_method() != "gl_compatibility";
#else
	return true;
#endif
}

void CssSurface::glide() {
	const double time = now();
	const uint64_t frame = Engine::get_singleton()->get_process_frames();
	if (!gliding && busy_in != frame) {
		// The last picture can be a whole frame old here, and the script still be done in time for the next one.
		busy_in = frame;
		busy_since = time;
	}
	if (gliding || time - busy_since < GLIDE_EVERY || !is_visible_in_tree() || vgcss_is_draft(engine)) {
		return;
	}
	if (drawn_in == frame || !can_show_now()) {
		return;
	}
	gliding = true;
	const bool news = std::exchange(changed, changed && !glided);
	if (pumping == 0) {
		// Android adds to this queue while the script runs, see `input_devices/buffering/agile_event_flushing`.
		Input::get_singleton()->flush_buffered_events();
	}
	vgcss_glide(engine, time);
	if (changed) {
		flush_shapes();
		place_slots();
		show_now();
		busy_since = now();
		glided = true;
	}
	changed = changed || news;
	gliding = false;
}

/// Draws the rest of a long page, which does not show, so that a scroll finds it ready.
void CssSurface::paint_late() {
	if (!vgcss_is_late(engine)) {
		return;
	}
	const bool news = changed;
	vgcss_paint_late(engine);
	if (!vgcss_is_late(engine)) {
		flush_shapes();
	}
	// The picture is the same, so nobody has to draw it again.
	changed = news;
}

void CssSurface::update_item(uint32_t id, const VgcssItemState &state) {
	RenderingServer *rs = RenderingServer::get_singleton();
	Item &item = items[id];
	item.parent = state.parent;
	if (state.masked != 0 && !item.mask.is_valid()) {
		item.mask = rs->canvas_item_create();
		// Nothing of the mask shows itself, and its children show only where it has alpha.
		rs->canvas_item_set_canvas_group_mode(item.mask, RenderingServer::CANVAS_GROUP_MODE_CLIP_ONLY);
		rs->canvas_item_set_visible(item.mask, !item.hidden);
		rs->canvas_item_set_parent(item.rid, item.mask);
		rs->canvas_item_set_draw_index(item.rid, 0);
		rs->canvas_item_set_transform(item.rid, Transform2D());
	} else if (state.masked == 0 && item.mask.is_valid()) {
		rs->canvas_item_set_parent(item.rid, RID());
		rs->free_rid(item.mask);
		item.mask = RID();
	}
	const RID outer = item.mask.is_valid() ? item.mask : item.rid;
	// Each copy of a RID is a call to Godot, so there is only one.
	rs->canvas_item_set_parent(outer, state.parent == 0 ? window : state.above != 0 ? RID(items[state.parent].rid) : canvas_of(state.parent));
	rs->canvas_item_set_draw_index(outer, state.index);
	const float *m = state.matrix;
	rs->canvas_item_set_transform(outer, Transform2D(m[0], m[1], m[2], m[3], m[4], m[5]));
	rs->canvas_item_set_modulate(item.rid, Color(1.0, 1.0, 1.0, state.opacity));
	if (state.clip != 0 && !item.content.is_valid()) {
		item.content = rs->canvas_item_create();
		rs->canvas_item_set_parent(item.content, item.rid);
		rs->canvas_item_set_clip(item.content, true);
	}
	if (state.clip == 2 && !item.cut.is_valid()) {
		item.cut = rs->canvas_item_create();
		rs->canvas_item_set_canvas_group_mode(item.cut, RenderingServer::CANVAS_GROUP_MODE_CLIP_ONLY);
		rs->canvas_item_set_parent(item.cut, item.rid);
		rs->canvas_item_set_parent(item.content, item.cut);
	} else if (state.clip != 2 && item.cut.is_valid()) {
		rs->canvas_item_set_parent(item.content, item.rid);
		rs->free_rid(item.cut);
		item.cut = RID();
	}
	if (item.content.is_valid()) {
		// The clip rectangle moves with the content, so take its scroll position and its scale away again.
		const Vector2 scroll(state.scroll[0], state.scroll[1]), scale(state.scale[0], state.scale[1]);
		const float *c = state.clip_rect;
		rs->canvas_item_set_transform(item.content, Transform2D(scale.x, 0.0f, 0.0f, scale.y, -scroll.x, -scroll.y));
		rs->canvas_item_set_custom_rect(item.content, true, Rect2((Vector2(c[0], c[1]) + scroll) / scale, Vector2(c[2], c[3]) / scale));
	}
}

/// Plain rectangles, the cheapest thing to draw.
void CssSurface::draw_square(RID canvas, const Rect2 &rect, const VgcssBox &box) {
	RenderingServer *rs = RenderingServer::get_singleton();
	const float top = box.border[0], right = box.border[1], bottom = box.border[2], left = box.border[3];
	const auto fill = [&](float x, float y, float w, float h, const VgcssRgba &color) {
		if (w > 0.0f && h > 0.0f && color.a > 0.0f) {
			rs->canvas_item_add_rect(canvas, Rect2(rect.position + Vector2(x, y), Vector2(w, h)), to_color(color));
		}
	};
	const float w = rect.size.x, h = rect.size.y;
	fill(0.0f, 0.0f, w, h, box.fill);
	fill(0.0f, 0.0f, w, top, box.border_color[0]);
	fill(w - right, top, right, h - top - bottom, box.border_color[1]);
	fill(0.0f, h - bottom, w, bottom, box.border_color[2]);
	fill(0.0f, top, left, h - top - bottom, box.border_color[3]);
}

void CssSurface::draw_rounded(RID canvas, const Rect2 &rect, const VgcssBox &box) {
	Shapes::Look look;
	bool framed = true;
	float thinnest = INFINITY;
	for (size_t i = 0; i < 4; i++) {
		look.radius[i] = { box.radius[i][0] * pixel_ratio, box.radius[i][1] * pixel_ratio };
		framed = framed && box.border[i] > 0.0f && box.border_color[i].a >= 1.0f;
		thinnest = MIN(thinnest, box.border[i]);
	}
	Shapes::Look body = look;
	Rect2 inside = rect;
	if (framed) {
		// Two smooth edges on top of each other would let the fill shine through: end it below the border.
		inside = rect.grow(-0.5f * thinnest);
		for (auto &corner : body.radius) {
			for (float &radius : corner) {
				radius = MAX(0.0f, radius - 0.5f * thinnest * pixel_ratio);
			}
		}
	}
	shapes.draw(canvas, inside, pixel_ratio, body, to_color(box.fill));
	for (size_t i = 0; i < 4; i++) {
		look.border[i] = box.border[i] * pixel_ratio;
	}
	uint32_t done = 0;
	for (uint32_t side = 0; side < 4; side++) {
		if ((done & (1u << side)) || box.border[side] <= 0.0f) {
			continue;
		}
		const Color color = to_color(box.border_color[side]);
		look.sides = 0;
		for (uint32_t other = side; other < 4; other++) {
			// A side without a width takes any colour, so that most boxes need one ring.
			if (box.border[other] <= 0.0f || to_color(box.border_color[other]) == color) {
				look.sides |= 1u << other;
			}
		}
		for (uint32_t other = 0; other < side; other++) {
			look.sides |= box.border[other] <= 0.0f ? 1u << other : 0u;
		}
		done |= look.sides;
		shapes.draw(canvas, rect, pixel_ratio, look, color);
	}
}

void CssSurface::draw_box(uint32_t id, const VgcssBox &box) {
	const RID canvas = items[id].canvas();
	const Rect2 rect(box.x, box.y, box.w, box.h);
	if (box.shadow) {
		Shapes::Look look;
		// The deviation of the blur is half of the CSS value.
		look.blur = 0.5f * box.blur * pixel_ratio;
		for (size_t i = 0; i < 4; i++) {
			for (size_t axis = 0; axis < 2; axis++) {
				const float radius = box.radius[i][axis];
				look.radius[i][axis] = radius > 0.0f ? MAX(0.0f, radius + box.spread) * pixel_ratio : 0.0f;
			}
		}
		if (box.hollow) {
			Shapes::Hole hole;
			hole.rect = Rect2(box.from[0], box.from[1], box.w, box.h);
			std::copy_n(&box.radius[0][0], 8, &hole.radius[0][0]);
			shapes.draw(canvas, rect.grow(box.spread), pixel_ratio, look, to_color(box.fill), &hole);
		} else {
			shapes.draw(canvas, rect.grow(box.spread), pixel_ratio, look, to_color(box.fill));
		}
	} else if (std::all_of(std::begin(box.radius), std::end(box.radius), [](const float(&r)[2]) { return r[0] <= 0.0f || r[1] <= 0.0f; })) {
		draw_square(canvas, rect, box);
	} else {
		draw_rounded(canvas, rect, box);
	}
}

void CssSurface::draw_text(uint32_t id, uint32_t segment_id, Vector2 position, Color color) {
	RenderingServer *rs = RenderingServer::get_singleton();
	const Segment &segment = segments[segment_id];
	const RID canvas = canvas_of(id);
	const bool scaled = std::abs(segment.scale - 1.0f) > 0.001f;
	fonts->set_drawing(true);
	fonts->prepare();
	// The screen can have changed since the text was shaped.
	const float density = segment.dense ? fonts->density(segment.scale) : 0.0f;
	// Letters stand on whole pixels.
	position.y = std::round(position.y * pixel_ratio) / pixel_ratio;
	if (scaled) {
		rs->canvas_item_add_set_transform(canvas, Transform2D(segment.scale, 0, 0, segment.scale, position.x, position.y));
		position = Vector2();
	}
	if (segment.letter_spacing == 0.0f) {
		ts->shaped_text_draw(segment.shaped, canvas, position, -1.0, -1.0, color, density);
	} else {
		const TypedArray<Dictionary> glyphs = ts->shaped_text_get_glyphs(segment.shaped);
		for (int64_t i = 0; i < glyphs.size(); i++) {
			const Dictionary glyph = glyphs[i];
			const RID font_rid = glyph["font_rid"];
			if (font_rid.is_valid()) {
				ts->font_draw_glyph(font_rid, canvas, glyph["font_size"], position + Vector2(glyph["offset"]), glyph["index"], color, density);
			}
			position.x += float(double(glyph["advance"])) + segment.letter_spacing / segment.scale;
		}
	}
	if (scaled) {
		rs->canvas_item_add_set_transform(canvas, Transform2D());
	}
}

void CssSurface::draw_picture(uint32_t id, const Ref<Texture2D> &texture, const Rect2 &rect, const Rect2 &part, const float (*radius)[2]) {
	const RID canvas = items[id].rid;
	const bool square = std::all_of(radius, radius + 4, [](const float(&r)[2]) { return r[0] <= 0.0f || r[1] <= 0.0f; });
	if (square) {
		const Vector2 size = texture->get_size();
		texture->draw_rect_region(canvas, rect, Rect2(part.position * size, part.size * size), Color(1, 1, 1), false, false);
		return;
	}
	// A fan inside the shape, and around it a ring that fades out over one pixel of the screen.
	const Vector2 corners[4] = { rect.position, rect.position + Vector2(rect.size.x, 0), rect.position + rect.size, rect.position + Vector2(0, rect.size.y) };
	const Vector2 inward[4] = { Vector2(1, 1), Vector2(-1, 1), Vector2(-1, -1), Vector2(1, -1) };
	const float half = 0.5f / pixel_ratio;
	PackedVector2Array points, uvs;
	PackedColorArray colors;
	PackedInt32Array indices;
	const auto add = [&](const Vector2 &point, float alpha) {
		points.push_back(point);
		uvs.push_back(part.position + (point - rect.position) / rect.size * part.size);
		colors.push_back(Color(1, 1, 1, alpha));
	};
	add(rect.get_center(), 1.0f);
	for (size_t i = 0; i < 4; i++) {
		const Vector2 r(radius[i][0], radius[i][1]);
		const Vector2 centre = corners[i] + r * inward[i];
		const int steps = CLAMP(int(std::ceil(MAX(r.x, r.y) * pixel_ratio * 0.5f)), 1, 48);
		for (int step = 0; step <= steps; step++) {
			const float angle = PI * (1.0f + 0.5f * (float(i) + float(step) / float(steps)));
			const Vector2 direction(std::cos(angle), std::sin(angle));
			const Vector2 edge = centre + direction * r;
			add(edge - direction * half, 1.0f);
			add(edge + direction * half, 0.0f);
		}
	}
	const int rim = (int(points.size()) - 1) / 2;
	for (int i = 0; i < rim; i++) {
		const int a = 1 + 2 * i, b = 1 + 2 * ((i + 1) % rim);
		for (const int index : { 0, a, b, a, a + 1, b + 1, a, b + 1, b }) {
			indices.push_back(index);
		}
	}
	RenderingServer::get_singleton()->canvas_item_add_triangle_array(canvas, indices, points, colors, uvs, PackedInt32Array(), PackedFloat32Array(), texture->get_rid());
}

void CssSurface::draw_blurred(uint32_t id, uint32_t element, const Blurs::Look &look) {
	if (const Ref<Texture2D> *texture = pictures.getptr(element)) {
		const std::shared_ptr<Blurs::Blurred> blurred = blurs.get(*texture, look);
		RenderingServer::get_singleton()->canvas_item_add_texture_rect(items[id].rid, blurred->rect, blurred->texture);
		items[id].blurred.push_back(blurred);
	}
}

/// Keeps the letters at the start of a part that fit into `width`. Letters of several characters stay whole.
float CssSurface::cut_segment(uint32_t segment_id, float width, bool keep_one) {
	Segment &segment = segments[segment_id];
	const Vector2i range = ts->shaped_text_get_range(segment.shaped);
	int64_t end = range.x + int64_t(hit_char(segment_id, width));
	while (end > range.x && caret_x(segment_id, uint32_t(end - range.x)) > width) {
		// The left side of this letter is the end of the one before it. To ask for the character before it costs far more: Godot
		// looks for the characters in the whole text. Text from right to left needs that all the same.
		const Vector2 letter = ts->shaped_text_get_grapheme_bounds(segment.shaped, end);
		const int64_t before = ts->shaped_text_hit_test_position(segment.shaped, letter.x);
		end = before < end ? before : ts->shaped_text_prev_character_pos(segment.shaped, end);
	}
	if (end <= range.x) {
		if (!keep_one) {
			return 0.0f;
		}
		end = ts->shaped_text_next_character_pos(segment.shaped, range.x);
	}
	end = MIN(end, int64_t(range.y));
	const RID part = ts->shaped_text_substr(segment.shaped, range.x, end - range.x);
	if (segment.owned) {
		ts->free_rid(segment.shaped);
	}
	segment.shaped = part;
	segment.owned = true;
	return advance(part) * segment.scale + segment.letter_spacing * float(end - range.x);
}

float CssSurface::caret_x(uint32_t segment_id, uint32_t character) const {
	const Segment &segment = segments[segment_id];
	const Vector2i range = ts->shaped_text_get_range(segment.shaped);
	const int64_t position = MIN(int64_t(range.x) + character, int64_t(range.y));
	if (position <= range.x) {
		return 0.0f;
	}
	// After the last letter it is on the right of the text, also of one that is written from right to left.
	if (position == range.y) {
		return advance(segment.shaped) * segment.scale + segment.letter_spacing * float(character);
	}
	// The caret after the character before this place. It is on the left of a letter that is written from right to left, and
	// inside of a glyph that stands for several letters.
	const Rect2 caret = ts->shaped_text_get_carets(segment.shaped, position)["leading_rect"];
	return caret.position.x * segment.scale + segment.letter_spacing * float(character);
}

uint32_t CssSurface::hit_char(uint32_t segment_id, float x) const {
	const Segment &segment = segments[segment_id];
	return hit_in(segment.shaped, segment, x);
}

uint32_t CssSurface::hit_whole(uint32_t segment_id, uint32_t count, float x) const {
	const Segment &segment = segments[segment_id];
	// The text of the paragraph, from which `cut_segment` took the part.
	const RID paragraph = ts->shaped_text_get_parent(segment.shaped);
	if (!paragraph.is_valid()) {
		return hit_in(segment.shaped, segment, x);
	}
	const RID whole = ts->shaped_text_substr(paragraph, ts->shaped_text_get_range(segment.shaped).x, count);
	const uint32_t hit = hit_in(whole, segment, x);
	ts->free_rid(whole);
	return hit;
}

/// The character of a text at `x`, with the size and the letter spacing of a segment.
uint32_t CssSurface::hit_in(const RID &shaped, const Segment &segment, float x) const {
	const Vector2i range = ts->shaped_text_get_range(shaped);
	const float length = float(range.y - range.x);
	// Take the letter spacing out of the position.
	const float natural = advance(shaped) * segment.scale;
	const float shown = natural + segment.letter_spacing * length;
	const float inside = shown > 0.0f ? x * natural / shown / segment.scale : 0.0f;
	const int64_t hit = ts->shaped_text_hit_test_position(shaped, inside);
	return uint32_t(CLAMP(hit, int64_t(range.x), int64_t(range.y)) - range.x);
}

std::vector<std::array<float, 2>> CssSurface::selection_of(uint32_t segment_id, uint32_t start, uint32_t end) const {
	const Segment &segment = segments[segment_id];
	const Vector2i range = ts->shaped_text_get_range(segment.shaped);
	const int64_t from = MIN(int64_t(range.x) + start, int64_t(range.y));
	const int64_t to = MIN(int64_t(range.x) + end, int64_t(range.y));
	const PackedVector2Array spans = ts->shaped_text_get_selection(segment.shaped, from, to);
	const float length = float(range.y - range.x);
	const float natural = advance(segment.shaped);
	const bool mirrored = ts->shaped_text_get_inferred_direction(segment.shaped) == TextServer::DIRECTION_RTL;
	std::vector<std::array<float, 2>> out;
	for (const Vector2 &span : spans) {
		// The characters on the left of each edge, for the letter spacing between them.
		Vector2 before(float(from - range.x), float(to - range.x));
		if (spans.size() > 1) {
			before = natural > 0.0f ? span / natural * length : Vector2();
		} else if (mirrored) {
			before = Vector2(length - before.y, length - before.x);
		}
		out.push_back({ float(span.x) * segment.scale + segment.letter_spacing * float(before.x), float(span.y) * segment.scale + segment.letter_spacing * float(before.y) });
	}
	return out;
}

// ---------------------------------------------------------------- input, frame

void CssSurface::touch_clock() {
	vgcss_time(engine, now());
}

/// A screen reader needs no more than ten pictures of the page in a second.
void CssSurface::tell_changes() {
	if (!telling || !untold || now() - told_at < TELL_EVERY) {
		return;
	}
	untold = false;
	told_at = now();
	semantics.read(engine);
	// The focus can be another one, also without a change in the document.
	queue_accessibility_update();
}

void CssSurface::access_action(const Variant &data, int64_t id, int64_t action) {
	// Numbers of `AccessibilityServer.AccessibilityAction`, and those of `vgcss_access_action`.
	constexpr uint32_t CLICK = 0, FOCUS = 1, BLUR = 2, MORE = 3, LESS = 4, NUMBER = 5, TEXT = 6, SCROLL_BY = 7, SCROLL_TO = 8, SHOW = 9;
	// The unit of a scroll is an item or a page. A page leaves some of the old content in sight.
	const float part = data.get_type() == Variant::INT && int64_t(data) == 0 ? 0.2f : 0.9f;
	uint32_t what = CLICK;
	Vector2 at;
	double number = 0.0;
	CharString text;
	switch (action) {
		case 0: // Click.
		case 3: // Collapse.
		case 4: // Expand.
			break;
		case 1:
			what = FOCUS;
			break;
		case 2:
			what = BLUR;
			break;
		case 5:
			what = LESS;
			break;
		case 6:
			what = MORE;
			break;
		case 12:
		case 14:
		case 15:
		case 16:
			what = SCROLL_BY;
			at = action == 12 ? Vector2(0, part) : (action == 16 ? Vector2(0, -part) : Vector2(action == 15 ? part : -part, 0));
			break;
		case 17:
			what = SHOW;
			break;
		case 19:
			what = SCROLL_TO;
			at = data;
			break;
		case 20:
			what = data.get_type() == Variant::STRING ? TEXT : NUMBER;
			if (what == TEXT) {
				text = String(data).utf8();
			} else {
				number = data;
			}
			break;
		default:
			return;
	}
	nested([&] { vgcss_access_action(engine, uint32_t(id), what, what == NUMBER ? number : double(at.x), at.y, utf8_of(text), size_t(text.length())); });
	if ((what == CLICK || what == FOCUS || what == TEXT) && vgcss_focused(engine) != 0 && is_inside_tree() && !has_focus()) {
		grab_focus();
	}
}

RID CssSurface::_get_focused_accessibility_element() const {
	const RID element = semantics.element(vgcss_focused(engine));
	return element.is_valid() ? element : get_accessibility_element();
}

Array CssSurface::get_accessibility_tree() {
	const VgcssAccessNode *nodes;
	const uint8_t *letters;
	const size_t count = vgcss_access_tree(engine, &nodes, &letters);
	Array out;
	for (size_t i = 0; i < count; i++) {
		const VgcssAccessNode &node = nodes[i];
		Dictionary told;
		told["id"] = node.id;
		told["parent"] = node.parent;
		told["role"] = node.role;
		told["flags"] = node.flags;
		told["rect"] = Rect2(node.rect[0], node.rect[1], node.rect[2], node.rect[3]);
		const char *names[] = { "name", "description", "value", "placeholder", "language", "role_description", "url" };
		for (int which = 0; which < 7; which++) {
			if (which == 0 || node.texts[which][1] > 0) {
				told[names[which]] = to_text(letters + node.texts[which][0], node.texts[which][1]);
			}
		}
		if (node.flags & vgcss::ACCESS_NUMERIC) {
			told["number"] = node.numbers[0];
		}
		out.push_back(told);
	}
	return out;
}

/// Sends the waiting events. A listener can call every method of this class.
void CssSurface::pump() {
	if (gliding) {
		return;
	}
	const uint8_t *data;
	size_t length;
	pumping++;
	follow_typing();
	while (vgcss_next_event(engine, &data, &length)) {
		// A listener can take itself off, so the call holds its own reference.
		const Callable current = listener;
		bool prevented = false;
		if (current.is_valid()) {
			prevented = bool(current.call(to_text(data, length)));
		}
		vgcss_answer(engine, prevented);
		follow_typing();
	}
	follow_typing();
	pumping--;
	queue_render();
}

template <typename F>
void CssSurface::nested(F &&call) {
	touch_clock();
	vgcss_begin_events(engine);
	call();
	pump();
	vgcss_end_events(engine);
}

void CssSurface::queue_render() {
	if (!render_queued && is_inside_tree()) {
		render_queued = true;
		callable_mp(this, &CssSurface::render).call_deferred();
	}
}

/// Runs after every script of this frame, and before Godot draws.
void CssSurface::render() {
	// The flag stays on until the end: what a listener changes here is drawn here.
	vgcss_observe(engine);
	pump();
	vgcss_update(engine);
	paint();
	follow_typing();
	render_queued = false;
	untold = true;
	ask_for_backdrops();
	// The mouse can rest while the content below it moves or changes its style, so this is not only for its events. Godot
	// looks again at what is below the mouse, which can send events, so it is the last step.
	set_default_cursor_shape(CursorShape(vgcss_cursor(engine)));
	const bool news = std::exchange(changed, false);
	if (waiting() > 0 || vgcss_is_late(engine)) {
		const uint64_t frame = Engine::get_singleton()->get_process_frames();
		if (news && !work_queued) {
			// The new picture goes first.
			work_queued = true;
			work_asked = frame;
			RenderingServer::get_singleton()->connect("frame_post_draw", Callable(this, "_work_after_draw"), CONNECT_ONE_SHOT);
		} else if (frame > work_asked + (work_queued ? 1 : 0)) {
			// The picture stays, or Godot draws nothing, as for a window that is minimized.
			work_asked = frame;
			paint_late();
			ask_for_backdrops();
			sweep();
		}
	}
	if (news) {
		// In its low processor mode Godot draws only after a change, and an item that went is none for it, such as the last
		// step of a scroll bar that fades. This call counts, and writes what is there.
		RenderingServer::get_singleton()->canvas_item_set_light_mask(get_canvas_item(), get_light_mask());
		emit_signal("picture_changed");
	}
}

void CssSurface::send_pointer(uint32_t phase, int32_t id, uint32_t kind, Vector2 at, int32_t button, uint32_t pressed, uint32_t modifiers) {
	touch_clock();
	vgcss_pointer(engine, phase, id, kind, at.x, at.y, button, pressed, modifiers);
	pump();
	// Keys arrive only where Godot has its focus. A finger or a control without text does not bring it here, but selected text does.
	const bool keys = vgcss_focused(engine) != 0 || (kind == 0 && vgcss_has_selection(engine));
	if ((phase == 0 || phase == 2) && keys && is_inside_tree() && !has_focus()) {
		grab_focus();
	}
}

/// CSS pixels for a delta of 1 in a gesture. The content follows the fingers also on a page that is larger than the system asks for.
float CssSurface::point() const {
#ifdef ANDROID_ENABLED
	// Godot divides the pixels of the screen by this, see `GodotGestureHandler.onScroll`.
	const float pixels = 5.0f;
#else
	// A point of the system. Godot on macOS makes the pixels of all windows with the largest scale.
	const float pixels = DisplayServer::get_singleton()->screen_get_max_scale();
#endif
	return pixels / (get_viewport()->get_final_transform() * get_global_transform_with_canvas()).get_scale().y;
}

void CssSurface::watch_gestures(bool on) {
	Window *window = get_window();
	// Events come to the window of the system first.
	while (window && window->is_embedded() && window->get_parent()) {
		window = window->get_parent()->get_window();
	}
	if (!window) {
		return;
	}
	const Callable watcher(this, "_watch_gesture");
	if (on != window->is_connected("window_input", watcher)) {
		if (on) {
			window->connect("window_input", watcher);
		} else {
			window->disconnect("window_input", watcher);
		}
	}
	gesture.unref();
}

/// `Input` of Godot 4.8 gives each gesture to the window twice, as the same object. The surface gets copies, which have its meta data.
void CssSurface::watch_gesture(const Ref<InputEvent> &event) {
	if (!Object::cast_to<InputEventPanGesture>(event.ptr())) {
		return;
	}
	if (event == gesture) {
		event->set_meta(GIVEN_BEFORE, true);
	}
	gesture = event;
}

void CssSurface::_gui_input(const Ref<InputEvent> &event) {
	const Ref<InputEventKey> key = event;
	if (key.is_valid()) {
		touch_clock();
		const bool tab = key->get_keycode() == KEY_TAB;
		bool used = tab || vgcss_focused(engine) != 0;
		vgcss_key(engine, key->is_pressed(), uint32_t(key->get_keycode()), uint32_t(key->get_physical_keycode()), uint32_t(key->get_unicode()), key->is_echo(), modifiers_of(key));
		pump();
		// Copy and select all work without a focus. The other shortcuts are for the app then.
		const bool copies = key->is_command_or_control_pressed() && (key->get_keycode() == KEY_A || key->get_keycode() == KEY_C);
		used = used || (copies && vgcss_has_selection(engine));
		if (used) {
			accept_event();
		}
		return;
	}
	const Ref<InputEventScreenTouch> touch = event;
	if (touch.is_valid()) {
		const uint32_t phase = touch->is_canceled() ? 3 : (touch->is_pressed() ? 0 : 2);
#ifdef ANDROID_ENABLED
		const uint32_t finger = 1u << (uint32_t(touch->get_index()) & 31);
		if (phase != 0 && (fingers & finger) == 0) {
			// A gesture took it, see below.
			accept_event();
			return;
		}
		fingers = phase == 0 ? fingers | finger : fingers & ~finger;
#endif
		send_pointer(phase, FIRST_TOUCH_ID + touch->get_index(), 1, touch->get_position(), 0, touch->is_pressed() ? 1 : 0, 0);
		accept_event();
		return;
	}
	const Ref<InputEventScreenDrag> drag = event;
	if (drag.is_valid()) {
#ifdef ANDROID_ENABLED
		if ((fingers & (1u << (uint32_t(drag->get_index()) & 31))) == 0) {
			accept_event();
			return;
		}
#endif
		send_pointer(1, FIRST_TOUCH_ID + drag->get_index(), 1, drag->get_position(), -1, 1, 0);
		accept_event();
		return;
	}
	const Ref<InputEventPanGesture> pan = event;
	if (pan.is_valid()) {
		if (pan->has_meta(GIVEN_BEFORE)) {
			accept_event();
			return;
		}
#ifdef ANDROID_ENABLED
		// A project can switch these gestures on. Two fingers then make them in place of their drags, at the place of the first one.
		// Nobody tells where the others are, so they end here.
		if (fingers != 0) {
			int32_t first = 0;
			while ((fingers & (1u << first)) == 0) {
				first++;
			}
			for (int32_t other = first + 1; other < 32; other++) {
				if ((fingers & (1u << other)) != 0) {
					send_pointer(3, FIRST_TOUCH_ID + other, 1, pan->get_position(), -1, 0, 0);
				}
			}
			fingers = 1u << first;
			send_pointer(1, FIRST_TOUCH_ID + first, 1, pan->get_position(), -1, 1, 0);
			accept_event();
			return;
		}
#endif
		touch_clock();
		const Vector2 delta = pan->get_delta() * point();
		vgcss_wheel(engine, pan->get_position().x, pan->get_position().y, delta.x, delta.y, false, modifiers_of(pan));
		pump();
		accept_event();
		return;
	}
	// The touch events are here already: skip the mouse that Godot makes of them.
	if (event->get_device() == InputEvent::DEVICE_ID_EMULATION) {
		return;
	}
	const Ref<InputEventMouseMotion> motion = event;
	if (motion.is_valid()) {
		buttons = buttons_of(int64_t(motion->get_button_mask()));
		send_pointer(1, MOUSE_ID, 0, motion->get_position(), -1, buttons, modifiers_of(motion));
		return;
	}
	const Ref<InputEventMouseButton> button = event;
	if (button.is_valid()) {
		const Vector2 at = button->get_position();
		Vector2 wheel;
		int32_t number = -1;
		switch (button->get_button_index()) {
			case MOUSE_BUTTON_LEFT: number = 0; break;
			case MOUSE_BUTTON_MIDDLE: number = 1; break;
			case MOUSE_BUTTON_RIGHT: number = 2; break;
			case MOUSE_BUTTON_XBUTTON1: number = 3; break;
			case MOUSE_BUTTON_XBUTTON2: number = 4; break;
			case MOUSE_BUTTON_WHEEL_UP: wheel.y = -1; break;
			case MOUSE_BUTTON_WHEEL_DOWN: wheel.y = 1; break;
			case MOUSE_BUTTON_WHEEL_LEFT: wheel.x = -1; break;
			case MOUSE_BUTTON_WHEEL_RIGHT: wheel.x = 1; break;
			default: return;
		}
		if (number < 0) {
			if (button->is_pressed()) {
				const float factor = button->get_factor() > 0.0f ? button->get_factor() : 1.0f;
				float step = WHEEL_STEP;
				bool smooth = true;
#ifdef MACOS_ENABLED
				if (is_precise(factor)) {
					step = 32.0f * point();
					smooth = false;
				}
#endif
				wheel *= step * factor;
				touch_clock();
				vgcss_wheel(engine, at.x, at.y, wheel.x, wheel.y, smooth, modifiers_of(button));
				pump();
			}
		} else {
			const uint32_t bit = button_bit(button->get_button_index());
			if (button->is_pressed() && (held & (bit | ~buttons_of(int64_t(button->get_button_mask())))) != 0) {
				// One went up and nobody told us, for example because a menu of the system took the release.
				forget_buttons();
				vgcss_pointer(engine, 3, MOUSE_ID, 0, 0, 0, -1, 0, 0);
			}
			held = button->is_pressed() ? held | bit : held & ~bit;
			buttons = button->is_pressed() ? buttons | bit : buttons & ~bit;
			send_pointer(button->is_pressed() ? 0 : 2, MOUSE_ID, 0, at, number, buttons, modifiers_of(button));
		}
		accept_event();
	}
}

/// The mouse after the window lost the keyboard while a button was down. Godot then forgets which control has the button, and
/// its own release does not reach an extension. The system still tells this window of each move and of the release, and in a
/// browser the page gets them: a press is a click, and a drag goes on.
void CssSurface::_input(const Ref<InputEvent> &event) {
	const Ref<InputEventMouse> mouse = event;
	if (dropped == 0 || mouse.is_null() || mouse->get_device() == InputEvent::DEVICE_ID_EMULATION) {
		return;
	}
	const Ref<InputEventMouseButton> button = event;
	if (button.is_valid()) {
		const uint32_t bit = button_bit(button->get_button_index());
		const bool ours = !button->is_pressed() && (dropped & bit) != 0;
		// Godot gives a new press to the control below it. The press also tells which of the others are still down.
		dropped &= button->is_pressed() ? buttons_of(int64_t(button->get_button_mask())) & ~bit : ~bit;
		set_process_input(dropped != 0);
		if (!ours) {
			return;
		}
	} else if (buttons_of(int64_t(mouse->get_button_mask())) == 0) {
		return;
	}
	_gui_input(make_input_local(event));
	if (is_inside_tree()) {
		get_viewport()->set_input_as_handled();
	}
}

void CssSurface::forget_buttons() {
	buttons = held = dropped = 0;
	set_process_input(false);
}

/// The colour picker of Godot in a window of its own. It lives until the user closes it.
void CssSurface::pick_color(uint32_t element, const String &value) {
	PopupPanel *popup = memnew(PopupPanel);
	ColorPicker *picker = memnew(ColorPicker);
	picker->set_edit_alpha(false);
	picker->set_presets_visible(false);
	picker->set_sampler_visible(false);
	picker->set_modes_visible(false);
	picker->set_pick_color(Color::html(value));
	picker->connect("color_changed", callable_mp(this, &CssSurface::color_picked).bind(element));
	popup->connect("popup_hide", callable_mp(this, &CssSurface::color_chosen).bind(element, popup));
	popup->add_child(picker);
	add_child(popup, false, INTERNAL_MODE_BACK);
	popup->popup_centered();
}

void CssSurface::color_picked(const Color &color, uint32_t element) {
	const CharString text = (String("#") + color.to_html(false)).utf8();
	vgcss_picked(engine, element, utf8_of(text), size_t(text.length()), false);
	pump();
}

void CssSurface::color_chosen(uint32_t element, Object *popup) {
	vgcss_picked(engine, element, nullptr, 0, true);
	pump();
	Node *node = Object::cast_to<Node>(popup);
	if (node) {
		node->queue_free();
	}
}

bool CssSurface::_has_point(const Vector2 &point) const {
	return covers(point);
}

void CssSurface::_notification(int what) {
	switch (what) {
		case NOTIFICATION_ENTER_TREE:
			set_process_internal(true);
			watch_gestures(true);
			RenderingServer::get_singleton()->connect("frame_pre_draw", Callable(this, "_godot_draws"));
			break;
		case NOTIFICATION_READY:
			// Godot turns it on for each class that has `_input`.
			set_process_input(false);
			break;
		case NOTIFICATION_WM_WINDOW_FOCUS_IN:
			keyboard_elsewhere = false;
			break;
		case NOTIFICATION_WM_WINDOW_FOCUS_OUT:
			keyboard_elsewhere = true;
			dropped = held;
			set_process_input(dropped != 0);
			break;
		case NOTIFICATION_INTERNAL_PROCESS:
			glided = false;
			vgcss_frame(engine, now());
			pump();
			make_blurs();
			tell_changes();
			break;
		case NOTIFICATION_MOUSE_EXIT:
			if (buttons == 0) {
				forget_buttons();
				touch_clock();
				vgcss_pointer(engine, 3, MOUSE_ID, 0, 0, 0, -1, 0, 0);
				pump();
			}
			break;
		case NOTIFICATION_VISIBILITY_CHANGED:
			if (is_visible_in_tree()) {
				break;
			}
			[[fallthrough]];
		case NOTIFICATION_EXIT_TREE:
			if (what == NOTIFICATION_EXIT_TREE) {
				watch_gestures(false);
				RenderingServer::get_singleton()->disconnect("frame_pre_draw", Callable(this, "_godot_draws"));
				// Godot has taken the elements out with that of the node.
				semantics.forget();
				telling = false;
			}
#ifdef ANDROID_ENABLED
			fingers = 0;
#endif
			// The release will not come here. The events wait for the next frame, because this can be the middle of a call.
			forget_buttons();
			vgcss_cancel_pointers(engine);
			if (what == NOTIFICATION_EXIT_TREE) {
				sweep(true);
			}
			break;
		case NOTIFICATION_ACCESSIBILITY_UPDATE:
			// Godot sends it only while a screen reader listens.
			if (!telling) {
				telling = true;
				told_at = now();
				semantics.read(engine);
			}
			semantics.write(get_accessibility_element(), callable_mp(this, &CssSurface::access_action));
			break;
		case NOTIFICATION_ACCESSIBILITY_INVALIDATE:
			semantics.forget();
			telling = false;
			break;
		case NOTIFICATION_OS_IME_UPDATE:
			if (has_focus()) {
				const DisplayServer *display = DisplayServer::get_singleton();
				const CharString text = display->ime_get_text().utf8();
				// Each window has a control with the focus, and Godot tells all of them. The text is for the window with the keyboard.
				if (keyboard_elsewhere && text.length() > 0) {
					break;
				}
				touch_clock();
				vgcss_compose(engine, utf8_of(text), size_t(text.length()), uint32_t(MAX(0, display->ime_get_selection().x)));
				pump();
			}
			break;
		case NOTIFICATION_PREDELETE:
			// The controls belong to the application, so they must not go with the surface.
			while (!slots.is_empty()) {
				drop_slot(slots.begin()->key);
			}
			break;
		default:
			break;
	}
}

// ------------------------------------------------------- pictures and controls

String CssSurface::get_computed_value(int64_t id, const String &property, int64_t pseudo) {
	const CharString name = property.utf8();
	const uint8_t *data;
	size_t length;
	vgcss_computed(engine, uint32_t(id), utf8_of(name), size_t(name.length()), uint32_t(pseudo), &data, &length);
	return to_text(data, length);
}

void CssSurface::set_texture(int64_t id, const Ref<Texture2D> &texture) {
	if (texture.is_valid()) {
		const Vector2 size = texture->get_size();
		// A picture can arrive after its element went.
		if (!vgcss_set_picture(engine, uint32_t(id), size.x, size.y)) {
			return;
		}
		pictures[uint32_t(id)] = texture;
	} else {
		pictures.erase(uint32_t(id));
		vgcss_set_picture(engine, uint32_t(id), -1.0f, -1.0f);
	}
	queue_render();
}

void CssSurface::set_backdrop_listener(const Callable &callable) {
	backdrop_listener = callable;
}

/// `size` is the natural size in CSS pixels: the texture can be smaller. The listener gave the id.
void CssSurface::set_backdrop(int64_t id, const Ref<Texture2D> &texture, Vector2 size) {
	if (texture.is_valid() && vgcss_set_backdrop(engine, uint32_t(id), size.x, size.y)) {
		pictures[uint32_t(id)] = texture;
	} else {
		pictures.erase(uint32_t(id));
	}
	queue_render();
}

/// The paint finds out which pictures the boxes show.
void CssSurface::ask_for_backdrops() {
	const uint8_t *data;
	size_t length;
	while (vgcss_next_backdrop(engine, &data, &length)) {
		const Callable current = backdrop_listener;
		if (current.is_valid()) {
			current.call(to_text(data, length));
		}
	}
}

void CssSurface::set_control(int64_t id, Control *control) {
	const uint32_t element = uint32_t(id);
	const bool known_element = vgcss_set_control(engine, element, control != nullptr);
	if (control == nullptr || !known_element) {
		drop_slot(element);
	} else {
		CssSlot **known = slots.getptr(element);
		CssSlot *slot = known != nullptr ? *known : nullptr;
		if (slot == nullptr) {
			slot = memnew(CssSlot);
			slot->element = element;
			slot->set_mouse_filter(MOUSE_FILTER_IGNORE);
			slot->set_clip_contents(true);
			slot->hide();
			add_child(slot, false, INTERNAL_MODE_BACK);
			slots[element] = slot;
		}
		slot->hold(control);
	}
	queue_render();
}

void CssSurface::drop_slot(uint32_t id) {
	if (CssSlot **known = slots.getptr(id)) {
		CssSlot *slot = *known;
		slots.erase(id);
		slot->leave();
	}
}

void CssSurface::let_go() {
	for (const uint32_t id : std::exchange(gone, {})) {
		pictures.erase(id);
		drop_slot(id);
	}
}

void CssSurface::place_slots() {
	// A control can call a script when it moves or hides, and the script can change the list.
	std::vector<uint32_t> ids;
	for (const KeyValue<uint32_t, CssSlot *> &entry : slots) {
		ids.push_back(entry.key);
	}
	for (const uint32_t id : ids) {
		float at[10];
		const uint32_t item = vgcss_slot(engine, id, at);
		if (CssSlot **slot = slots.getptr(id)) {
			(*slot)->set_visible(item != 0);
		}
		CssSlot **slot = slots.getptr(id);
		if (slot != nullptr && item != 0) {
			(*slot)->put(items[item].rid, Rect2(at[0], at[1], at[2], at[3]), Transform2D(at[4], at[5], at[6], at[7], at[8], at[9]));
		}
	}
}

void CssSurface::text_input(const VgcssTextInput &input) {
	Typing next;
	next.active = input.active;
	next.restart = input.restart || (typing && typing->restart);
	next.kind = input.kind;
	next.text = to_text(input.text, input.length);
	next.selection[0] = input.selection[0];
	next.selection[1] = input.selection[1];
	next.caret = Rect2(input.caret[0], input.caret[1], input.caret[2], input.caret[3]);
	typing = next;
}

Transform2D CssSurface::get_window_transform() const {
	if (!is_inside_tree()) {
		return Transform2D();
	}
	const Viewport *viewport = get_viewport();
	// Godot warns about a picture that no container shows, such as the one of a screen in the 3D world.
	const Node *parent = viewport->get_parent();
	const bool alone = viewport->is_class("SubViewport") && !(parent && parent->is_class("SubViewportContainer"));
	return (alone ? viewport->get_final_transform() : viewport->get_screen_transform()) * get_global_transform_with_canvas();
}

void CssSurface::follow_typing() {
	if (!typing) {
		return;
	}
	const Typing input = *std::exchange(typing, std::nullopt);
	if (!is_inside_tree()) {
		return;
	}
	DisplayServer *display = DisplayServer::get_singleton();
	const int64_t window = get_window()->get_window_id();
	const bool keyboard = display->has_feature(DisplayServer::FEATURE_VIRTUAL_KEYBOARD);
	if (!input.active) {
		if (keyboard) {
			display->virtual_keyboard_hide();
		}
		if (display->has_feature(DisplayServer::FEATURE_IME)) {
			display->window_set_ime_active(false, window);
		}
		return;
	}
	const bool focused = has_focus();
	if (input.restart) {
		grab_focus();
	}
	const Rect2 caret = get_window_transform().xform(input.caret);
	if (display->has_feature(DisplayServer::FEATURE_IME)) {
		if (input.restart) {
			display->window_set_ime_active(true, window);
		}
		display->window_set_ime_position(Vector2i(caret.position + Vector2(0, caret.size.y)), window);
		// The list of an input method stays off this rectangle.
		display->window_set_ime_rect(Rect2i(caret), window);
	}
	if (keyboard && input.restart) {
		int32_t ends[2] = { int32_t(input.selection[0]), int32_t(input.selection[1]) };
		const bool android = OS::get_singleton()->has_feature("android");
		if (android) {
			// Android counts UTF-16 units.
			for (int32_t &end : ends) {
				int32_t pairs = 0;
				for (int32_t i = 0; i < end && i < input.text.length(); i++) {
					pairs += input.text[i] > 0xFFFF ? 1 : 0;
				}
				end += pairs;
			}
		}
		// Any end but -1 counts as a selection, also an empty one.
		const auto show = [&] {
			display->virtual_keyboard_show(input.text, caret, DisplayServer::VirtualKeyboardType(input.kind), -1, ends[0], ends[0] == ends[1] ? -1 : ends[1]);
		};
		show();
		// Godot for Android sets the type of the keyboard after the text. A change between one line, several lines and a
		// password puts the text in again and the caret at its start, where Backspace finds nothing. The second call has
		// the right type from the beginning. Another control can have used the keyboard while this one had no focus.
		static int64_t last_kind = -1;
		if (android && (!focused || last_kind != int64_t(input.kind)) && ends[1] > 0) {
			show();
		}
		last_kind = input.kind;
	}
}

void CssSurface::set_event_listener(const Callable &callable) {
	listener = callable;
}

void CssSurface::listen(int64_t id, const String &type, bool on) {
	const CharString name = type.utf8();
	vgcss_listen(engine, uint32_t(id), utf8_of(name), size_t(name.length()), on);
}

void CssSurface::set_pointer_capture(int64_t id, int64_t pointer, bool on) {
	vgcss_capture(engine, uint32_t(id), int32_t(pointer), on);
}

bool CssSurface::focus_element(int64_t id, int64_t focus_visible, bool prevent_scroll) {
	bool done = false;
	nested([&] { done = vgcss_focus(engine, uint32_t(id), int32_t(focus_visible), prevent_scroll); });
	if (done && is_inside_tree() && !has_focus()) {
		grab_focus();
	}
	return done;
}

void CssSurface::blur_element() {
	nested([&] { vgcss_blur(engine); });
}

int64_t CssSurface::get_focused_element() const {
	return vgcss_focused(engine);
}

int64_t CssSurface::hit_test(Vector2 at) const {
	return vgcss_hit_test(engine, at.x, at.y);
}

bool CssSurface::covers(Vector2 at) const {
	return Rect2(Vector2(), get_size()).has_point(at) && vgcss_covers(engine, at.x, at.y);
}

Rect2 CssSurface::get_caret_rect() const {
	float r[4];
	return vgcss_caret(engine, r) ? Rect2(r[0], r[1], r[2], r[3]) : Rect2(0, 0, -1, -1);
}

bool CssSurface::scroll_element_to(int64_t id, Vector2 to, int64_t behavior) {
	touch_clock();
	const bool moved = vgcss_scroll_to(engine, uint32_t(id), to.x, to.y, uint32_t(behavior));
	queue_render();
	return moved;
}

void CssSurface::scroll_element_into_view(int64_t id, int64_t block, int64_t inline_axis, bool smooth) {
	touch_clock();
	vgcss_scroll_into_view(engine, uint32_t(id), uint32_t(block), uint32_t(inline_axis), smooth);
	queue_render();
}

PackedFloat32Array CssSurface::get_metrics(int64_t id) {
	PackedFloat32Array out;
	out.resize(13);
	float numbers[12] = {};
	out[0] = float(vgcss_metrics(engine, uint32_t(id), numbers));
	for (int i = 0; i < 12; i++) {
		out[i + 1] = numbers[i];
	}
	return out;
}

void CssSurface::show_top_layer(int64_t id, int64_t kind) {
	nested([&] { vgcss_show_top_layer(engine, uint32_t(id), uint32_t(kind)); });
}

void CssSurface::hide_top_layer(int64_t id) {
	nested([&] { vgcss_hide_top_layer(engine, uint32_t(id)); });
}

bool CssSurface::go_back() {
	const bool used = vgcss_go_back(engine);
	pump();
	return used;
}

Array CssSurface::get_text_state(int64_t id) {
	const uint8_t *data;
	size_t length;
	uint32_t selection[2];
	Array out;
	if (vgcss_text_state(engine, uint32_t(id), &data, &length, selection)) {
		out.push_back(to_text(data, length));
		out.push_back(selection[0]);
		out.push_back(selection[1]);
	}
	return out;
}

void CssSurface::set_text_value(int64_t id, const String &value) {
	const CharString text = value.utf8();
	touch_clock();
	vgcss_set_text_state(engine, uint32_t(id), utf8_of(text), size_t(text.length()), -1, -1);
	queue_render();
}

void CssSurface::set_text_selection(int64_t id, int64_t start, int64_t end) {
	touch_clock();
	vgcss_set_text_state(engine, uint32_t(id), nullptr, 0, int32_t(start), int32_t(end));
	queue_render();
}

void CssSurface::edit_text(int64_t id, const String &input_type, const String &text) {
	const CharString kind = input_type.utf8();
	const CharString data = text.utf8();
	bool known = false;
	nested([&] { known = vgcss_edit_text(engine, uint32_t(id), utf8_of(kind), size_t(kind.length()), utf8_of(data), size_t(data.length())); });
	ERR_FAIL_COND_MSG(!known, vformat("edit_text() does not know the input type \"%s\".", input_type));
}

PackedInt32Array CssSurface::get_selection() const {
	uint32_t ends[4];
	PackedInt32Array out;
	if (vgcss_selection(engine, ends)) {
		for (const uint32_t number : ends) {
			out.push_back(int32_t(number));
		}
	}
	return out;
}

void CssSurface::set_selection(int64_t anchor, int64_t anchor_offset, int64_t focus, int64_t focus_offset) {
	const uint32_t ends[4] = { uint32_t(anchor), uint32_t(MAX(anchor_offset, 0)), uint32_t(focus), uint32_t(MAX(focus_offset, 0)) };
	vgcss_set_selection(engine, ends);
	queue_render();
}

Rect2 CssSurface::get_caret_at(int64_t node, int64_t offset) {
	const uint32_t place[2] = { uint32_t(node), uint32_t(MAX(offset, 0)) };
	float rect[4];
	return vgcss_caret_at(engine, place, rect) ? Rect2(rect[0], rect[1], rect[2], rect[3]) : Rect2(0, 0, -1, -1);
}

PackedInt32Array CssSurface::get_place_at(Vector2 at) {
	uint32_t place[2];
	PackedInt32Array out;
	if (vgcss_place_at(engine, at.x, at.y, place)) {
		out.push_back(int32_t(place[0]));
		out.push_back(int32_t(place[1]));
	}
	return out;
}

PackedInt32Array CssSurface::step_text(int64_t node, int64_t offset, int64_t step, bool forward, double goal) {
	uint32_t place[2] = { uint32_t(node), uint32_t(MAX(offset, 0)) };
	PackedInt32Array out;
	if (vgcss_step_text(engine, place, uint32_t(step), forward, float(goal))) {
		out.push_back(int32_t(place[0]));
		out.push_back(int32_t(place[1]));
	}
	return out;
}

String CssSurface::get_selected_text() {
	const uint8_t *data;
	size_t length;
	vgcss_selected_text(engine, &data, &length);
	return to_text(data, length);
}

PackedFloat32Array CssSurface::get_text_rects(int64_t start, int64_t start_offset, int64_t end, int64_t end_offset) {
	const uint32_t ends[4] = { uint32_t(start), uint32_t(MAX(start_offset, 0)), uint32_t(end), uint32_t(MAX(end_offset, 0)) };
	return numbers_of([&](float(*out)[4], size_t capacity) { return vgcss_text_rects(engine, ends, out, capacity); });
}

// ----------------------------------------------------------------- public API

bool CssSurface::load_table(const PackedByteArray &table, bool user_agent) {
	const bool ok = vgcss_load(engine, table.ptr(), size_t(table.size()), user_agent) == 0;
	ERR_FAIL_COND_V_MSG(!ok, false, "CssSurface: the CSS table does not fit this engine version. Build the app again.");
	return true;
}

void CssSurface::clear_tables() {
	vgcss_clear_tables(engine);
	queue_render();
}

void CssSurface::set_environment(Vector2 viewport, bool dark, bool reduced_motion, bool hover) {
	vgcss_set_env(engine, viewport.x, viewport.y, dark, reduced_motion, hover);
	RenderingServer::get_singleton()->canvas_item_set_custom_rect(window, true, Rect2(Vector2(), viewport));
	queue_render();
}

void CssSurface::set_scrollbars(bool shows) {
	vgcss_set_scrollbars(engine, shows);
	queue_render();
}

void CssSurface::set_edge_effect(int64_t effect) {
	vgcss_set_edge_effect(engine, uint32_t(effect));
}

void CssSurface::set_screen(double ratio, const Vector4 &safe_area) {
	const float area[4] = { float(safe_area.x), float(safe_area.y), float(safe_area.z), float(safe_area.w) };
	const float next = ratio > 0.0 ? float(ratio) : 1.0f;
	if (next != pixel_ratio) {
		texts.clear();
	}
	pixel_ratio = next;
	fonts->set_pixel_ratio(pixel_ratio);
	vgcss_set_screen(engine, pixel_ratio, area);
	queue_render();
}

int64_t CssSurface::apply(const PackedByteArray &numbers, const String &texts) {
	const CharString utf8 = texts.utf8();
	const int32_t count = vgcss_apply(engine, numbers.ptr(), size_t(numbers.size()), utf8_of(utf8), size_t(utf8.length()));
	let_go();
	ERR_FAIL_COND_V_MSG(count < 0, -1, "CssSurface: malformed change batch.");
	queue_render();
	// Outside the tree no frame comes that could do it.
	if (!is_inside_tree() || waiting() > MOST_WAITING) {
		sweep(true);
	}
	return count;
}

void CssSurface::restyle() {
	vgcss_restyle(engine);
}

void CssSurface::update_layout() {
	vgcss_update(engine);
}

/// Once in a frame, so that many new pictures do not stop one.
void CssSurface::make_blurs() {
	const uint64_t frame = Engine::get_singleton()->get_process_frames() + 1;
	if (frame != blurred_in && blurs.work()) {
		blurred_in = frame;
		queue_redraw();
	}
}

/// After items were recorded.
void CssSurface::flush_shapes() {
	if (shapes.is_full()) {
		shapes.clear();
		vgcss_repaint(engine);
		vgcss_paint(engine);
	}
	shapes.flush();
}

void CssSurface::paint() {
	vgcss_paint(engine);
	flush_shapes();
	make_blurs();
	place_slots();
}

Rect2 CssSurface::get_element_rect(int64_t id) const {
	float r[4];
	return vgcss_rect(engine, uint32_t(id), r) ? Rect2(r[0], r[1], r[2], r[3]) : Rect2(0, 0, -1, -1);
}

PackedFloat32Array CssSurface::get_line_rects(int64_t id) const {
	return numbers_of([&](float(*out)[4], size_t capacity) { return vgcss_line_rects(engine, uint32_t(id), out, capacity); });
}

Array CssSurface::get_used_fonts() const {
	Array out;
	for (const TextUse &use : paragraphs) {
		if (!use.text) {
			continue;
		}
		const RID shaped = use.text->value.shaped;
		for (int64_t i = 0; i < ts->shaped_get_run_count(shaped); i++) {
			const RID font = ts->shaped_get_run_font_rid(shaped, i);
			const String text = ts->shaped_get_run_text(shaped, i);
			if (!font.is_valid() && text.replace(String::chr(0xFFFC), "").is_empty()) {
				// A box in the text.
				continue;
			}
			const Fonts::Look look = font.is_valid() ? fonts->look_of(font) : Fonts::Look();
			Dictionary run;
			run["text"] = text;
			run["family"] = look.family;
			run["weight"] = look.weight;
			run["thicker"] = look.thicker;
			out.push_back(run);
		}
	}
	return out;
}

Dictionary CssSurface::take_stats() {
	const VgcssStats stats = vgcss_stats(engine);
	Dictionary out;
	out["styled"] = stats.styled;
	out["shared"] = stats.shared;
	out["boxes_built"] = stats.boxes_built;
	out["measured"] = stats.measured;
	out["painted"] = stats.painted;
	out["nodes"] = stats.nodes;
	out["looked"] = stats.looked;
	// Texts that are shaped, and the memory of those that no element shows.
	out["texts"] = int64_t(texts.size());
	out["idle_text_bytes"] = int64_t(texts.idle_bytes());
	out["waiting"] = int64_t(waiting());
	out["late"] = vgcss_is_late(engine);
	return out;
}

int64_t CssSurface::get_heap_bytes() const {
	return int64_t(vgcss_heap_bytes());
}

void CssSurface::_bind_methods() {
	// For signals during which a listener before can free the surface. Godot asks each `Callable` for its object then, and
	// one of `callable_mp` reads that from the freed surface (godot-cpp, also its `master` of December 2026).
	ClassDB::bind_method(D_METHOD("_work_after_draw"), &CssSurface::work_after_draw);
	ClassDB::bind_method(D_METHOD("_watch_gesture", "event"), &CssSurface::watch_gesture);
	ClassDB::bind_method(D_METHOD("_godot_draws"), &CssSurface::godot_draws);
	ClassDB::bind_method(D_METHOD("add_font", "family", "data", "unicode_range"), &CssSurface::add_font, DEFVAL(String()));
	ClassDB::bind_method(D_METHOD("add_font_file", "family", "path", "unicode_range"), &CssSurface::add_font_file, DEFVAL(String()));
	ClassDB::bind_method(D_METHOD("warm_fonts", "languages"), &CssSurface::warm_fonts);
	ClassDB::bind_method(D_METHOD("load_table", "table", "user_agent"), &CssSurface::load_table);
	ClassDB::bind_method(D_METHOD("clear_tables"), &CssSurface::clear_tables);
	ClassDB::bind_method(D_METHOD("set_environment", "viewport", "dark", "reduced_motion", "hover"), &CssSurface::set_environment);
	ClassDB::bind_method(D_METHOD("set_scrollbars", "shows"), &CssSurface::set_scrollbars);
	ClassDB::bind_method(D_METHOD("set_edge_effect", "effect"), &CssSurface::set_edge_effect);
	ClassDB::bind_method(D_METHOD("set_screen", "pixel_ratio", "safe_area"), &CssSurface::set_screen);
	ClassDB::bind_method(D_METHOD("glide"), &CssSurface::glide);
	ClassDB::bind_method(D_METHOD("apply", "numbers", "texts"), &CssSurface::apply);
	ClassDB::bind_method(D_METHOD("restyle"), &CssSurface::restyle);
	ClassDB::bind_method(D_METHOD("update_layout"), &CssSurface::update_layout);
	ClassDB::bind_method(D_METHOD("paint"), &CssSurface::paint);
	ClassDB::bind_method(D_METHOD("get_element_rect", "id"), &CssSurface::get_element_rect);
	ClassDB::bind_method(D_METHOD("get_line_rects", "id"), &CssSurface::get_line_rects);
	ClassDB::bind_method(D_METHOD("get_used_fonts"), &CssSurface::get_used_fonts);
	ClassDB::bind_method(D_METHOD("take_stats"), &CssSurface::take_stats);
	ClassDB::bind_method(D_METHOD("set_event_listener", "callable"), &CssSurface::set_event_listener);
	ClassDB::bind_method(D_METHOD("set_backdrop_listener", "callable"), &CssSurface::set_backdrop_listener);
	ClassDB::bind_method(D_METHOD("set_backdrop", "id", "texture", "size"), &CssSurface::set_backdrop);
	ClassDB::bind_method(D_METHOD("listen", "id", "type", "on"), &CssSurface::listen);
	ClassDB::bind_method(D_METHOD("set_pointer_capture", "id", "pointer", "on"), &CssSurface::set_pointer_capture);
	ClassDB::bind_method(D_METHOD("focus_element", "id", "focus_visible", "prevent_scroll"), &CssSurface::focus_element, DEFVAL(-1), DEFVAL(false));
	ClassDB::bind_method(D_METHOD("blur_element"), &CssSurface::blur_element);
	ClassDB::bind_method(D_METHOD("get_focused_element"), &CssSurface::get_focused_element);
	ClassDB::bind_method(D_METHOD("hit_test", "position"), &CssSurface::hit_test);
	ClassDB::bind_method(D_METHOD("covers", "position"), &CssSurface::covers);
	ClassDB::bind_method(D_METHOD("get_caret_rect"), &CssSurface::get_caret_rect);
	ClassDB::bind_method(D_METHOD("get_window_transform"), &CssSurface::get_window_transform);
	ClassDB::bind_method(D_METHOD("scroll_element_to", "id", "position", "behavior"), &CssSurface::scroll_element_to, DEFVAL(0));
	ClassDB::bind_method(D_METHOD("scroll_element_into_view", "id", "block", "inline_axis", "smooth"), &CssSurface::scroll_element_into_view, DEFVAL(0), DEFVAL(3), DEFVAL(false));
	ClassDB::bind_method(D_METHOD("get_metrics", "id"), &CssSurface::get_metrics);
	ClassDB::bind_method(D_METHOD("show_top_layer", "id", "kind"), &CssSurface::show_top_layer);
	ClassDB::bind_method(D_METHOD("hide_top_layer", "id"), &CssSurface::hide_top_layer);
	ClassDB::bind_method(D_METHOD("go_back"), &CssSurface::go_back);
	ClassDB::bind_method(D_METHOD("get_accessibility_tree"), &CssSurface::get_accessibility_tree);
	ClassDB::bind_method(D_METHOD("get_text_state", "id"), &CssSurface::get_text_state);
	ClassDB::bind_method(D_METHOD("set_text_value", "id", "value"), &CssSurface::set_text_value);
	ClassDB::bind_method(D_METHOD("set_text_selection", "id", "start", "end"), &CssSurface::set_text_selection);
	ClassDB::bind_method(D_METHOD("edit_text", "id", "input_type", "text"), &CssSurface::edit_text);
	ClassDB::bind_method(D_METHOD("get_selection"), &CssSurface::get_selection);
	ClassDB::bind_method(D_METHOD("set_selection", "anchor", "anchor_offset", "focus", "focus_offset"), &CssSurface::set_selection);
	ClassDB::bind_method(D_METHOD("get_caret_at", "node", "offset"), &CssSurface::get_caret_at);
	ClassDB::bind_method(D_METHOD("get_place_at", "at"), &CssSurface::get_place_at);
	ClassDB::bind_method(D_METHOD("step_text", "node", "offset", "step", "forward", "goal"), &CssSurface::step_text);
	ClassDB::bind_method(D_METHOD("get_selected_text"), &CssSurface::get_selected_text);
	ClassDB::bind_method(D_METHOD("get_text_rects", "start", "start_offset", "end", "end_offset"), &CssSurface::get_text_rects);
	ClassDB::bind_method(D_METHOD("get_computed_value", "id", "property", "pseudo"), &CssSurface::get_computed_value, DEFVAL(0));
	ClassDB::bind_method(D_METHOD("set_texture", "id", "texture"), &CssSurface::set_texture);
	ClassDB::bind_method(D_METHOD("set_control", "id", "control"), &CssSurface::set_control);
	ClassDB::bind_method(D_METHOD("get_heap_bytes"), &CssSurface::get_heap_bytes);
	ADD_SIGNAL(MethodInfo("picture_changed"));
}

} // namespace godot
