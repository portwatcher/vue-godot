#include "css_surface.h"
#include "slot.h"

#include <godot_cpp/classes/display_server.hpp>
#include <godot_cpp/classes/input_event_key.hpp>
#include <godot_cpp/classes/input_event_mouse_button.hpp>
#include <godot_cpp/classes/input_event_mouse_motion.hpp>
#include <godot_cpp/classes/input_event_pan_gesture.hpp>
#include <godot_cpp/classes/input_event_screen_drag.hpp>
#include <godot_cpp/classes/input_event_screen_touch.hpp>
#include <godot_cpp/classes/rendering_server.hpp>
#include <godot_cpp/classes/text_server_manager.hpp>
#include <godot_cpp/classes/window.hpp>
#include <godot_cpp/core/class_db.hpp>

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

int font_pixels(float size) {
	return MAX(1, int(std::lround(size)));
}

constexpr int METRICS_SIZE = 1000;
constexpr int32_t MOUSE_ID = 1;
constexpr int32_t FIRST_TOUCH_ID = 2;
/// Pixels for each notch of a mouse wheel, as in Chrome.
constexpr float WHEEL_STEP = 100.0f;
/// Godot on macOS multiplies the pixels of a trackpad by this.
constexpr float PAN_SCALE = 0.03f;
constexpr float PI = 3.14159265f;

double now() {
	const auto time = std::chrono::steady_clock::now().time_since_epoch();
	return std::chrono::duration<double, std::milli>(time).count();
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

} // namespace

/// Exact advance of a line. `shaped_text_get_size` rounds up to whole pixels.
float CssSurface::advance(const RID &shaped) const {
	const Vector2i range = ts->shaped_text_get_range(shaped);
	if (range.x >= range.y) {
		return 0.0f;
	}
	const Vector2 first = ts->shaped_text_get_grapheme_bounds(shaped, range.x);
	// At a boundary Godot returns the glyph that ends there.
	const Vector2 last = ts->shaped_text_get_grapheme_bounds(shaped, range.y);
	return float(MAX(first.y, last.y));
}

VgcssHost CssSurface::make_host() {
	VgcssHost host = {};
	host.user = this;
	host.font = [](void *u, const uint8_t *name, size_t length, uint16_t weight, bool italic) -> uint32_t {
		return self(u)->font(String::utf8(reinterpret_cast<const char *>(name), int64_t(length)), weight, italic);
	};
	host.font_metrics = [](void *u, uint32_t font, float size, float *out) {
		CssSurface *s = self(u);
		// Metrics of a small size are rounded to whole pixels: read them at a large one.
		out[0] = s->fonts[font].ascent * size;
		out[1] = s->fonts[font].descent * size;
	};
	host.shape = [](void *u, const VgcssRun *runs, size_t count, float *width) -> uint32_t {
		return self(u)->shape(runs, count, width);
	};
	host.wrap = [](void *u, uint32_t id, float width, uint32_t flags, VgcssSeg *out, size_t capacity) -> size_t {
		return self(u)->wrap(id, width, flags, out, capacity);
	};
	host.free_paragraph = [](void *u, uint32_t id) { self(u)->free_paragraph(id); };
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
		return id;
	};
	host.free_item = [](void *u, uint32_t id) {
		CssSurface *s = self(u);
		RenderingServer *rs = RenderingServer::get_singleton();
		if (s->items[id].content.is_valid()) {
			rs->free_rid(s->items[id].content);
		}
		rs->free_rid(s->items[id].rid);
		s->items[id] = Item();
		s->free_items.push_back(id);
	};
	host.update_item = [](void *u, uint32_t id, const VgcssItemState *state) { self(u)->update_item(id, *state); };
	host.clear_item = [](void *u, uint32_t id) {
		CssSurface *s = self(u);
		RenderingServer *rs = RenderingServer::get_singleton();
		rs->canvas_item_clear(s->items[id].rid);
		if (s->items[id].content.is_valid()) {
			rs->canvas_item_clear(s->items[id].content);
			// Clearing an item also switches its clip off.
			rs->canvas_item_set_clip(s->items[id].content, true);
		}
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
	host.clipboard_get = [](void *, uint8_t *out, size_t capacity) -> size_t {
		const CharString text = DisplayServer::get_singleton()->clipboard_get().utf8();
		return copy_out(utf8_of(text), size_t(text.length()), out, capacity);
	};
	host.clipboard_set = [](void *, const uint8_t *data, size_t length) {
		DisplayServer::get_singleton()->clipboard_set(to_text(data, length));
	};
	host.text_input = [](void *u, const VgcssTextInput *input) { self(u)->text_input(*input); };
	host.draw_picture = [](void *u, uint32_t id, uint32_t element, const float *r, const float *p, const float (*radius)[2]) {
		if (const Ref<Texture2D> *texture = self(u)->pictures.getptr(element)) {
			self(u)->draw_picture(id, *texture, Rect2(r[0], r[1], r[2], r[3]), Rect2(p[0], p[1], p[2], p[3]), radius);
		}
	};
	host.let_go = [](void *u, uint32_t element) { self(u)->gone.push_back(element); };
	return host;
}

CssSurface::CssSurface() {
	ts = TextServerManager::get_singleton()->get_primary_interface();
	// Index 0 of every pool means "none".
	paragraphs.resize(1);
	segments.resize(1);
	items.resize(1);
	const VgcssHost host = make_host();
	engine = vgcss_new(&host);
	set_focus_mode(FOCUS_ALL);
}

CssSurface::~CssSurface() {
	RenderingServer *rs = RenderingServer::get_singleton();
	for (uint32_t id = 1; id < paragraphs.size(); id++) {
		if (paragraphs[id].shaped.is_valid()) {
			free_paragraph(id);
		}
	}
	for (const Item &item : items) {
		if (item.content.is_valid()) {
			rs->free_rid(item.content);
		}
		if (item.rid.is_valid()) {
			rs->free_rid(item.rid);
		}
	}
	vgcss_free(engine);
	for (const Font &entry : fonts) {
		for (const RID &rid : entry.chain) {
			ts->free_rid(rid);
		}
	}
}

// ---------------------------------------------------------------- fonts, text

void CssSurface::add_font(const String &family, const PackedByteArray &data) {
	Face face;
	face.family = family.to_lower();
	face.data = data;
	faces.push_back(face);
}

/// A font object for each weight and slant. `create_font_linked_variation` does not
/// work here: linked fonts share the axis coordinates of their base font, so the last
/// weight would apply to all of them. The file bytes are shared, not copied.
RID CssSurface::cut(const Face &face, int weight, bool italic) {
	const RID font = ts->create_font();
	ts->font_set_data(font, face.data);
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
	ts->font_set_variation_coordinates(font, axes);
	if (italic) {
		ts->font_set_transform(font, Transform2D(1.0, 0.0, 0.2, 1.0, 0.0, 0.0));
	}
	return font;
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

uint32_t CssSurface::font(const String &family, int weight, bool italic) {
	Font entry;
	const PackedStringArray names = family.to_lower().split(",");
	for (int64_t i = 0; i < names.size(); i++) {
		for (const Face &face : faces) {
			if (face.family == names[i].strip_edges()) {
				entry.chain.push_back(cut(face, weight, italic));
			}
		}
	}
	if (entry.chain.empty() && !faces.empty()) {
		entry.chain.push_back(cut(faces[0], weight, italic));
	}
	if (entry.chain.empty()) {
		ERR_PRINT("CssSurface: call add_font() before the first layout.");
	} else {
		entry.ascent = float(ts->font_get_ascent(entry.chain[0], METRICS_SIZE)) / METRICS_SIZE;
		entry.descent = float(ts->font_get_descent(entry.chain[0], METRICS_SIZE)) / METRICS_SIZE;
		const int64_t glyph = ts->font_get_glyph_index(entry.chain[0], METRICS_SIZE, ' ', 0);
		entry.space = ts->font_get_glyph_advance(entry.chain[0], METRICS_SIZE, glyph).x / METRICS_SIZE;
	}
	fonts.push_back(entry);
	return uint32_t(fonts.size() - 1);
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

void CssSurface::drop_segments(Paragraph &paragraph) {
	for (const uint32_t id : paragraph.segments) {
		if (segments[id].owned) {
			ts->free_rid(segments[id].shaped);
		}
		segments[id] = Segment();
		free_segments.push_back(id);
	}
	paragraph.segments.clear();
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
	Paragraph &paragraph = paragraphs[id];
	paragraph = Paragraph();
	paragraph.shaped = ts->create_shaped_text();
	int64_t at = 0;
	for (size_t i = 0; i < count; i++) {
		const VgcssRun &run = runs[i];
		Paragraph::RunInfo info;
		info.start = at;
		if (run.length == 0) {
			info.object = true;
			info.length = 1;
			info.width = run.width;
			paragraph.spaces.push_back(false);
			ts->shaped_text_add_object(paragraph.shaped, int64_t(i), Vector2(run.width, 1.0), INLINE_ALIGNMENT_CENTER, 1);
		} else {
			const String text = String::utf8(reinterpret_cast<const char *>(run.text), int64_t(run.length));
			TypedArray<RID> chain;
			for (const RID &rid : fonts[run.font].chain) {
				chain.push_back(rid);
			}
			const int pixels = font_pixels(run.size);
			info.length = text.length();
			for (int64_t c = 0; c < info.length; c++) {
				paragraph.spaces.push_back(text[c] == ' ');
			}
			paragraph.space = MAX(paragraph.space, fonts[run.font].space * float(pixels));
			info.scale = run.size / float(pixels);
			info.letter_spacing = run.letter_spacing;
			paragraph.breaks = paragraph.breaks || text.contains("\n");
			ts->shaped_text_add_string(paragraph.shaped, text, chain, pixels, opentype_features(run.features));
		}
		at += info.length;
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
	*width = paragraph.natural;
	return id;
}

/// Godot counts the space after the last word of a line, CSS lets it hang. So search with room for one
/// more space, and go back to the exact width for a line that used the room for something else.
PackedInt32Array CssSurface::line_breaks(const Paragraph &paragraph, float limit, int64_t break_flags) const {
	const auto search = [&](float width, int64_t from) {
		return ts->shaped_text_get_line_breaks(paragraph.shaped, width, from, break_flags);
	};
	if (limit <= paragraph.space) {
		return search(limit, 0);
	}
	const auto width_of = [&](int64_t from, int64_t to) {
		while (to > from && paragraph.spaces[size_t(to - 1)]) {
			to--;
		}
		if (to <= from) {
			return 0.0f;
		}
		const Vector2 end = ts->shaped_text_get_grapheme_bounds(paragraph.shaped, to);
		const float right = to == int64_t(paragraph.spaces.size()) ? MAX(end.x, end.y) : end.x;
		return right - ts->shaped_text_get_grapheme_bounds(paragraph.shaped, from).x;
	};
	PackedInt32Array out;
	PackedInt32Array wide = search(limit + paragraph.space, 0);
	int64_t at = 0;
	while (at + 1 < wide.size()) {
		const int64_t from = wide[at];
		if (width_of(from, wide[at + 1]) <= limit + 0.01f) {
			out.push_back(wide[at]);
			out.push_back(wide[at + 1]);
			at += 2;
			continue;
		}
		const PackedInt32Array narrow = search(limit, from);
		if (narrow.size() < 2) {
			break;
		}
		out.push_back(narrow[0]);
		out.push_back(narrow[1]);
		if (narrow.size() < 4) {
			break;
		}
		wide = search(limit + paragraph.space, narrow[2]);
		at = 0;
	}
	return out;
}

size_t CssSurface::wrap(uint32_t id, float width, uint32_t flags, VgcssSeg *out, size_t capacity) {
	Paragraph &paragraph = paragraphs[id];
	const bool commit = (flags & vgcss::WRAP_COMMIT) != 0;
	if (commit) {
		drop_segments(paragraph);
	}
	size_t count = 0;
	const auto emit = [&](uint32_t line, uint32_t run, float x, float w, uint32_t handle, int64_t start, int64_t end) {
		if (count < capacity) {
			out[count] = { line, run, x, w, handle, uint32_t(start), uint32_t(end) };
		}
		count++;
	};
	if (width >= paragraph.natural && !paragraph.breaks) {
		float x = 0.0f;
		const bool single = paragraph.runs.size() == 1;
		for (size_t i = 0; i < paragraph.runs.size(); i++) {
			const Paragraph::RunInfo &info = paragraph.runs[i];
			uint32_t handle = 0;
			if (commit && !info.object) {
				Segment segment;
				segment.shaped = single ? paragraph.shaped : ts->shaped_text_substr(paragraph.shaped, info.start, info.length);
				segment.owned = !single;
				segment.scale = info.scale;
				segment.letter_spacing = info.letter_spacing;
				handle = add_segment(segment);
				paragraph.segments.push_back(handle);
			}
			emit(0, uint32_t(i), x, info.width, handle, 0, info.length);
			x += info.width;
		}
		return count;
	}
	// The break search knows neither fractional sizes nor letter spacing: scale the width instead.
	const float shaped_width = advance(paragraph.shaped);
	const float ratio = paragraph.natural > 0.0f ? shaped_width / paragraph.natural : 1.0f;
	int64_t break_flags = TextServer::BREAK_MANDATORY | TextServer::BREAK_WORD_BOUND;
	if (!(flags & vgcss::WRAP_KEEP_SPACES)) {
		break_flags |= TextServer::BREAK_TRIM_EDGE_SPACES;
	}
	if (flags & vgcss::WRAP_ANYWHERE) {
		break_flags |= TextServer::BREAK_GRAPHEME_BOUND | TextServer::BREAK_ADAPTIVE;
	}
	const float limit = std::isinf(width) ? 0.0f : MAX(width * ratio, 0.01f);
	const PackedInt32Array ranges = line_breaks(paragraph, limit, break_flags);
	for (int64_t r = 0; r + 1 < ranges.size(); r += 2) {
		float x = 0.0f;
		for (size_t i = 0; i < paragraph.runs.size(); i++) {
			const Paragraph::RunInfo &info = paragraph.runs[i];
			const int64_t from = MAX(int64_t(ranges[r]), info.start);
			const int64_t to = MIN(int64_t(ranges[r + 1]), info.start + info.length);
			if (from >= to) {
				continue;
			}
			if (info.object) {
				emit(uint32_t(r / 2), uint32_t(i), x, info.width, 0, 0, 1);
				x += info.width;
				continue;
			}
			Segment segment;
			segment.shaped = ts->shaped_text_substr(paragraph.shaped, from, to - from);
			segment.owned = true;
			segment.scale = info.scale;
			segment.letter_spacing = info.letter_spacing;
			const float w = advance(segment.shaped) * info.scale + info.letter_spacing * float(to - from);
			uint32_t handle = 0;
			if (commit) {
				handle = add_segment(segment);
				paragraph.segments.push_back(handle);
			} else {
				ts->free_rid(segment.shaped);
			}
			emit(uint32_t(r / 2), uint32_t(i), x, w, handle, from - info.start, to - info.start);
			x += w;
		}
	}
	return count;
}

void CssSurface::free_paragraph(uint32_t id) {
	Paragraph &paragraph = paragraphs[id];
	drop_segments(paragraph);
	ts->free_rid(paragraph.shaped);
	paragraph = Paragraph();
	free_paragraphs.push_back(id);
}

// ---------------------------------------------------------------------- paint

RID CssSurface::canvas_of(uint32_t item) const {
	return items[item].content.is_valid() ? items[item].content : items[item].rid;
}

void CssSurface::update_item(uint32_t id, const VgcssItemState &state) {
	RenderingServer *rs = RenderingServer::get_singleton();
	Item &item = items[id];
	rs->canvas_item_set_parent(item.rid, state.parent == 0 ? get_canvas_item() : canvas_of(state.parent));
	rs->canvas_item_set_draw_index(item.rid, state.index);
	const float *m = state.matrix;
	rs->canvas_item_set_transform(item.rid, Transform2D(m[0], m[1], m[2], m[3], m[4], m[5]));
	rs->canvas_item_set_modulate(item.rid, Color(1.0, 1.0, 1.0, state.opacity));
	if (state.clip != 0 && !item.content.is_valid()) {
		item.content = rs->canvas_item_create();
		rs->canvas_item_set_parent(item.content, item.rid);
		rs->canvas_item_set_clip(item.content, true);
	}
	if (item.content.is_valid()) {
		// The clip rectangle moves with the content, so add the scroll position again.
		const Vector2 scroll(state.scroll[0], state.scroll[1]);
		const float *c = state.clip_rect;
		rs->canvas_item_set_transform(item.content, Transform2D(0.0f, -scroll));
		rs->canvas_item_set_custom_rect(item.content, true, Rect2(Vector2(c[0], c[1]) + scroll, Vector2(c[2], c[3])));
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
	const RID canvas = items[id].rid;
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
		shapes.draw(canvas, rect.grow(box.spread), pixel_ratio, look, to_color(box.fill));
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
	if (scaled) {
		rs->canvas_item_add_set_transform(canvas, Transform2D(segment.scale, 0, 0, segment.scale, position.x, position.y));
		position = Vector2();
	}
	if (segment.letter_spacing == 0.0f) {
		ts->shaped_text_draw(segment.shaped, canvas, position, -1.0, -1.0, color);
	} else {
		const TypedArray<Dictionary> glyphs = ts->shaped_text_get_glyphs(segment.shaped);
		for (int64_t i = 0; i < glyphs.size(); i++) {
			const Dictionary glyph = glyphs[i];
			const RID font_rid = glyph["font_rid"];
			if (font_rid.is_valid()) {
				ts->font_draw_glyph(font_rid, canvas, glyph["font_size"], position + Vector2(glyph["offset"]), glyph["index"], color);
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

float CssSurface::caret_x(uint32_t segment_id, uint32_t character) const {
	const Segment &segment = segments[segment_id];
	const Vector2i range = ts->shaped_text_get_range(segment.shaped);
	const int64_t position = MIN(int64_t(range.x) + character, int64_t(range.y));
	if (position <= range.x) {
		return 0.0f;
	}
	const Vector2 bounds = ts->shaped_text_get_grapheme_bounds(segment.shaped, position);
	// At the end of the text Godot returns the last glyph, elsewhere the glyph that starts there.
	const float x = position == range.y ? MAX(bounds.x, bounds.y) : bounds.x;
	return x * segment.scale + segment.letter_spacing * float(character);
}

uint32_t CssSurface::hit_char(uint32_t segment_id, float x) const {
	const Segment &segment = segments[segment_id];
	const Vector2i range = ts->shaped_text_get_range(segment.shaped);
	const float length = float(range.y - range.x);
	// Take the letter spacing out of the position.
	const float natural = advance(segment.shaped) * segment.scale;
	const float shown = natural + segment.letter_spacing * length;
	const float inside = shown > 0.0f ? x * natural / shown / segment.scale : 0.0f;
	const int64_t hit = ts->shaped_text_hit_test_position(segment.shaped, inside);
	return uint32_t(CLAMP(hit, int64_t(range.x), int64_t(range.y)) - range.x);
}

// ---------------------------------------------------------------- input, frame

void CssSurface::touch_clock() {
	vgcss_time(engine, now());
}

/// Sends the waiting events. A listener can call every method of this class.
void CssSurface::pump() {
	const uint8_t *data;
	size_t length;
	while (vgcss_next_event(engine, &data, &length)) {
		bool prevented = false;
		if (listener.is_valid()) {
			prevented = bool(listener.call(to_text(data, length)));
		}
		vgcss_answer(engine, prevented);
	}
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
	render_queued = false;
}

void CssSurface::send_pointer(uint32_t phase, int32_t id, uint32_t kind, Vector2 at, int32_t button, uint32_t held, uint32_t modifiers) {
	touch_clock();
	vgcss_pointer(engine, phase, id, kind, at.x, at.y, button, held, modifiers);
	pump();
}

void CssSurface::_gui_input(const Ref<InputEvent> &event) {
	const Ref<InputEventKey> key = event;
	if (key.is_valid()) {
		touch_clock();
		const bool tab = key->get_keycode() == KEY_TAB;
		const bool used = tab || vgcss_focused(engine) != 0;
		vgcss_key(engine, key->is_pressed(), uint32_t(key->get_keycode()), uint32_t(key->get_physical_keycode()), uint32_t(key->get_unicode()), key->is_echo(), modifiers_of(key));
		pump();
		if (used) {
			accept_event();
		}
		return;
	}
	const Ref<InputEventScreenTouch> touch = event;
	if (touch.is_valid()) {
		const uint32_t phase = touch->is_canceled() ? 3 : (touch->is_pressed() ? 0 : 2);
		send_pointer(phase, FIRST_TOUCH_ID + touch->get_index(), 1, touch->get_position(), 0, touch->is_pressed() ? 1 : 0, 0);
		accept_event();
		return;
	}
	const Ref<InputEventScreenDrag> drag = event;
	if (drag.is_valid()) {
		send_pointer(1, FIRST_TOUCH_ID + drag->get_index(), 1, drag->get_position(), -1, 1, 0);
		accept_event();
		return;
	}
	const Ref<InputEventPanGesture> pan = event;
	if (pan.is_valid()) {
		touch_clock();
		const Vector2 delta = pan->get_delta() / PAN_SCALE;
		vgcss_wheel(engine, pan->get_position().x, pan->get_position().y, delta.x, delta.y, modifiers_of(pan));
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
		buttons = uint32_t(int64_t(motion->get_button_mask())) & 7;
		send_pointer(1, MOUSE_ID, 0, motion->get_position(), -1, buttons, modifiers_of(motion));
		return;
	}
	const Ref<InputEventMouseButton> button = event;
	if (button.is_valid()) {
		const Vector2 at = button->get_position();
		Vector2 wheel;
		int32_t number = -1;
		uint32_t bit = 0;
		switch (button->get_button_index()) {
			case MOUSE_BUTTON_LEFT: number = 0; bit = 1; break;
			case MOUSE_BUTTON_MIDDLE: number = 1; bit = 4; break;
			case MOUSE_BUTTON_RIGHT: number = 2; bit = 2; break;
			case MOUSE_BUTTON_WHEEL_UP: wheel.y = -1; break;
			case MOUSE_BUTTON_WHEEL_DOWN: wheel.y = 1; break;
			case MOUSE_BUTTON_WHEEL_LEFT: wheel.x = -1; break;
			case MOUSE_BUTTON_WHEEL_RIGHT: wheel.x = 1; break;
			default: return;
		}
		if (number < 0) {
			if (button->is_pressed()) {
				const float factor = button->get_factor() > 0.0f ? button->get_factor() : 1.0f;
				wheel *= WHEEL_STEP * factor;
				touch_clock();
				vgcss_wheel(engine, at.x, at.y, wheel.x, wheel.y, modifiers_of(button));
				pump();
			}
		} else {
			buttons = button->is_pressed() ? buttons | bit : buttons & ~bit;
			send_pointer(button->is_pressed() ? 0 : 2, MOUSE_ID, 0, at, number, buttons, modifiers_of(button));
		}
		accept_event();
	}
}

bool CssSurface::_has_point(const Vector2 &point) const {
	return Rect2(Vector2(), get_size()).has_point(point) && vgcss_covers(engine, point.x, point.y);
}

void CssSurface::_notification(int what) {
	switch (what) {
		case NOTIFICATION_ENTER_TREE:
			set_process_internal(true);
			break;
		case NOTIFICATION_INTERNAL_PROCESS:
			vgcss_frame(engine, now());
			pump();
			break;
		case NOTIFICATION_MOUSE_EXIT:
			if (buttons == 0) {
				touch_clock();
				vgcss_pointer(engine, 3, MOUSE_ID, 0, 0, 0, -1, 0, 0);
				pump();
			}
			break;
		case NOTIFICATION_OS_IME_UPDATE:
			if (has_focus()) {
				const DisplayServer *display = DisplayServer::get_singleton();
				const CharString text = display->ime_get_text().utf8();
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
		pictures[uint32_t(id)] = texture;
		const Vector2 size = texture->get_size();
		vgcss_set_picture(engine, uint32_t(id), size.x, size.y);
	} else {
		pictures.erase(uint32_t(id));
		vgcss_set_picture(engine, uint32_t(id), -1.0f, -1.0f);
	}
	queue_render();
}

void CssSurface::set_control(int64_t id, Control *control) {
	const uint32_t element = uint32_t(id);
	vgcss_set_control(engine, element, control != nullptr);
	if (control == nullptr) {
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
		slot->hold(nullptr);
		slot->queue_free();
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
	if (input.restart) {
		grab_focus();
	}
	const Rect2 caret = get_screen_transform().xform(Rect2(input.caret[0], input.caret[1], input.caret[2], input.caret[3]));
	if (display->has_feature(DisplayServer::FEATURE_IME)) {
		if (input.restart) {
			display->window_set_ime_active(true, window);
		}
		display->window_set_ime_position(Vector2i(caret.position + Vector2(0, caret.size.y)), window);
	}
	if (keyboard && input.restart) {
		display->virtual_keyboard_show(to_text(input.text, input.length), caret, DisplayServer::VirtualKeyboardType(input.kind), -1, int32_t(input.selection[0]), int32_t(input.selection[1]));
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

void CssSurface::scroll_element_to(int64_t id, Vector2 to, int64_t behavior) {
	touch_clock();
	vgcss_scroll_to(engine, uint32_t(id), to.x, to.y, uint32_t(behavior));
	queue_render();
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

// ----------------------------------------------------------------- public API

bool CssSurface::load_table(const PackedByteArray &table, bool user_agent) {
	const bool ok = vgcss_load(engine, table.ptr(), size_t(table.size()), user_agent) == 0;
	ERR_FAIL_COND_V_MSG(!ok, false, "CssSurface: the CSS table does not fit this engine version. Build the app again.");
	return true;
}

void CssSurface::set_environment(Vector2 viewport, bool dark, bool reduced_motion, bool hover) {
	vgcss_set_env(engine, viewport.x, viewport.y, dark, reduced_motion, hover);
	queue_render();
}

void CssSurface::set_screen(double ratio, const Vector4 &safe_area) {
	const float area[4] = { float(safe_area.x), float(safe_area.y), float(safe_area.z), float(safe_area.w) };
	pixel_ratio = ratio > 0.0 ? float(ratio) : 1.0f;
	for (const Font &entry : fonts) {
		for (const RID &rid : entry.chain) {
			ts->font_set_oversampling(rid, pixel_ratio);
		}
	}
	vgcss_set_screen(engine, pixel_ratio, area);
	queue_render();
}

int64_t CssSurface::apply(const PackedByteArray &numbers, const String &texts) {
	const CharString utf8 = texts.utf8();
	const int32_t count = vgcss_apply(engine, numbers.ptr(), size_t(numbers.size()), utf8_of(utf8), size_t(utf8.length()));
	let_go();
	ERR_FAIL_COND_V_MSG(count < 0, -1, "CssSurface: malformed change batch.");
	queue_render();
	return count;
}

void CssSurface::restyle() {
	vgcss_restyle(engine);
}

void CssSurface::update_layout() {
	vgcss_update(engine);
}

void CssSurface::paint() {
	vgcss_paint(engine);
	if (shapes.is_full()) {
		shapes.clear();
		vgcss_repaint(engine);
		vgcss_paint(engine);
	}
	shapes.flush();
	place_slots();
}

Rect2 CssSurface::get_element_rect(int64_t id) const {
	float r[4];
	return vgcss_rect(engine, uint32_t(id), r) ? Rect2(r[0], r[1], r[2], r[3]) : Rect2(0, 0, -1, -1);
}

PackedFloat32Array CssSurface::get_line_rects(int64_t id) const {
	std::vector<std::array<float, 4>> rects(16);
	const auto read = [&] { return vgcss_line_rects(engine, uint32_t(id), reinterpret_cast<float(*)[4]>(rects.data()), rects.size()); };
	size_t count = read();
	if (count > rects.size()) {
		rects.resize(count);
		count = read();
	}
	PackedFloat32Array out;
	for (size_t i = 0; i < count; i++) {
		for (const float number : rects[i]) {
			out.push_back(number);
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
	return out;
}

int64_t CssSurface::get_heap_bytes() const {
	return int64_t(vgcss_heap_bytes());
}

void CssSurface::_bind_methods() {
	ClassDB::bind_method(D_METHOD("add_font", "family", "data"), &CssSurface::add_font);
	ClassDB::bind_method(D_METHOD("load_table", "table", "user_agent"), &CssSurface::load_table);
	ClassDB::bind_method(D_METHOD("set_environment", "viewport", "dark", "reduced_motion", "hover"), &CssSurface::set_environment);
	ClassDB::bind_method(D_METHOD("set_screen", "pixel_ratio", "safe_area"), &CssSurface::set_screen);
	ClassDB::bind_method(D_METHOD("apply", "numbers", "texts"), &CssSurface::apply);
	ClassDB::bind_method(D_METHOD("restyle"), &CssSurface::restyle);
	ClassDB::bind_method(D_METHOD("update_layout"), &CssSurface::update_layout);
	ClassDB::bind_method(D_METHOD("paint"), &CssSurface::paint);
	ClassDB::bind_method(D_METHOD("get_element_rect", "id"), &CssSurface::get_element_rect);
	ClassDB::bind_method(D_METHOD("get_line_rects", "id"), &CssSurface::get_line_rects);
	ClassDB::bind_method(D_METHOD("take_stats"), &CssSurface::take_stats);
	ClassDB::bind_method(D_METHOD("set_event_listener", "callable"), &CssSurface::set_event_listener);
	ClassDB::bind_method(D_METHOD("listen", "id", "type", "on"), &CssSurface::listen);
	ClassDB::bind_method(D_METHOD("set_pointer_capture", "id", "pointer", "on"), &CssSurface::set_pointer_capture);
	ClassDB::bind_method(D_METHOD("focus_element", "id", "focus_visible", "prevent_scroll"), &CssSurface::focus_element, DEFVAL(-1), DEFVAL(false));
	ClassDB::bind_method(D_METHOD("blur_element"), &CssSurface::blur_element);
	ClassDB::bind_method(D_METHOD("get_focused_element"), &CssSurface::get_focused_element);
	ClassDB::bind_method(D_METHOD("hit_test", "position"), &CssSurface::hit_test);
	ClassDB::bind_method(D_METHOD("scroll_element_to", "id", "position", "behavior"), &CssSurface::scroll_element_to, DEFVAL(0));
	ClassDB::bind_method(D_METHOD("scroll_element_into_view", "id", "block", "inline_axis", "smooth"), &CssSurface::scroll_element_into_view, DEFVAL(0), DEFVAL(3), DEFVAL(false));
	ClassDB::bind_method(D_METHOD("get_metrics", "id"), &CssSurface::get_metrics);
	ClassDB::bind_method(D_METHOD("show_top_layer", "id", "kind"), &CssSurface::show_top_layer);
	ClassDB::bind_method(D_METHOD("hide_top_layer", "id"), &CssSurface::hide_top_layer);
	ClassDB::bind_method(D_METHOD("go_back"), &CssSurface::go_back);
	ClassDB::bind_method(D_METHOD("get_text_state", "id"), &CssSurface::get_text_state);
	ClassDB::bind_method(D_METHOD("set_text_value", "id", "value"), &CssSurface::set_text_value);
	ClassDB::bind_method(D_METHOD("set_text_selection", "id", "start", "end"), &CssSurface::set_text_selection);
	ClassDB::bind_method(D_METHOD("get_computed_value", "id", "property", "pseudo"), &CssSurface::get_computed_value, DEFVAL(0));
	ClassDB::bind_method(D_METHOD("set_texture", "id", "texture"), &CssSurface::set_texture);
	ClassDB::bind_method(D_METHOD("set_control", "id", "control"), &CssSurface::set_control);
	ClassDB::bind_method(D_METHOD("get_heap_bytes"), &CssSurface::get_heap_bytes);
}

} // namespace godot
