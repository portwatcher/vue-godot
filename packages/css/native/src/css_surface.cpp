#include "css_surface.h"

#include <godot_cpp/classes/rendering_server.hpp>
#include <godot_cpp/classes/text_server_manager.hpp>
#include <godot_cpp/core/class_db.hpp>

#include <cmath>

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
	Dictionary axes;
	axes[ts->name_to_tag("wght")] = weight;
	ts->font_set_variation_coordinates(font, axes);
	if (italic) {
		ts->font_set_transform(font, Transform2D(1.0, 0.0, 0.2, 1.0, 0.0, 0.0));
	}
	return font;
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
			ts->shaped_text_add_object(paragraph.shaped, int64_t(i), Vector2(run.width, 1.0), INLINE_ALIGNMENT_CENTER, 1);
		} else {
			const String text = String::utf8(reinterpret_cast<const char *>(run.text), int64_t(run.length));
			TypedArray<RID> chain;
			for (const RID &rid : fonts[run.font].chain) {
				chain.push_back(rid);
			}
			const int pixels = font_pixels(run.size);
			info.length = text.length();
			info.scale = run.size / float(pixels);
			info.letter_spacing = run.letter_spacing;
			paragraph.breaks = paragraph.breaks || text.contains("\n");
			ts->shaped_text_add_string(paragraph.shaped, text, chain, pixels);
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

size_t CssSurface::wrap(uint32_t id, float width, uint32_t flags, VgcssSeg *out, size_t capacity) {
	Paragraph &paragraph = paragraphs[id];
	const bool commit = (flags & vgcss::WRAP_COMMIT) != 0;
	if (commit) {
		drop_segments(paragraph);
	}
	size_t count = 0;
	const auto emit = [&](uint32_t line, uint32_t run, float x, float w, uint32_t handle) {
		if (count < capacity) {
			out[count] = { line, run, x, w, handle };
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
			emit(0, uint32_t(i), x, info.width, handle);
			x += info.width;
		}
		return count;
	}
	// The break search knows neither fractional sizes nor letter spacing: scale the width instead.
	const float shaped_width = advance(paragraph.shaped);
	const float ratio = paragraph.natural > 0.0f ? shaped_width / paragraph.natural : 1.0f;
	int64_t break_flags = TextServer::BREAK_MANDATORY | TextServer::BREAK_WORD_BOUND | TextServer::BREAK_TRIM_EDGE_SPACES;
	if (flags & vgcss::WRAP_ANYWHERE) {
		break_flags |= TextServer::BREAK_GRAPHEME_BOUND | TextServer::BREAK_ADAPTIVE;
	}
	const float limit = std::isinf(width) ? 0.0f : MAX(width * ratio, 0.01f);
	const PackedInt32Array ranges = ts->shaped_text_get_line_breaks(paragraph.shaped, limit, 0, break_flags);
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
				emit(uint32_t(r / 2), uint32_t(i), x, info.width, 0);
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
			emit(uint32_t(r / 2), uint32_t(i), x, w, handle);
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
		rs->canvas_item_set_custom_rect(item.content, true, Rect2(0, 0, state.size[0], state.size[1]));
	}
}

void CssSurface::draw_flat(RID canvas, const Rect2 &rect, const VgcssBox &box, float shadow) {
	// Rows of a list draw the same box again and again: keep one style box for each look.
	const std::string key(reinterpret_cast<const char *>(&box.radius), sizeof(VgcssBox) - offsetof(VgcssBox, radius));
	Ref<StyleBoxFlat> &style = boxes[key];
	if (style.is_null()) {
		style.instantiate();
		style->set_anti_aliased(true);
		static const Corner corners[4] = { CORNER_TOP_LEFT, CORNER_TOP_RIGHT, CORNER_BOTTOM_RIGHT, CORNER_BOTTOM_LEFT };
		for (int i = 0; i < 4; i++) {
			style->set_corner_radius(corners[i], int(std::lround(box.radius[i])));
		}
		if (shadow > 0.0f) {
			style->set_draw_center(false);
			style->set_shadow_color(to_color(box.fill));
			style->set_shadow_size(MAX(1, int(std::lround(shadow))));
		} else {
			style->set_bg_color(to_color(box.fill));
			style->set_draw_center(box.fill.a > 0.0f);
			style->set_border_width(SIDE_TOP, int(box.border[0]));
			style->set_border_width(SIDE_RIGHT, int(box.border[1]));
			style->set_border_width(SIDE_BOTTOM, int(box.border[2]));
			style->set_border_width(SIDE_LEFT, int(box.border[3]));
			for (int side = 0; side < 4; side++) {
				if (box.border[side] > 0.0f) {
					style->set_border_color(to_color(box.border_color[side]));
					break;
				}
			}
		}
	}
	style->draw(canvas, rect);
}

void CssSurface::draw_box(uint32_t id, const VgcssBox &box) {
	Rect2 rect(box.x, box.y, box.w, box.h);
	if (box.blur > 0.0f) {
		// A Gaussian of `blur / 2` fades over `blur` pixels, half of them inside the edge.
		rect = rect.grow(box.spread - box.blur * 0.5f);
		if (rect.size.x > 0.0f && rect.size.y > 0.0f) {
			draw_flat(items[id].rid, rect, box, box.blur);
		}
		return;
	}
	if (box.spread != 0.0f || box.x != 0.0f || box.y != 0.0f) {
		rect = rect.grow(box.spread);
	}
	draw_flat(items[id].rid, rect, box, 0.0f);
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

// ----------------------------------------------------------------- public API

bool CssSurface::load_table(const PackedByteArray &table, bool user_agent) {
	const bool ok = vgcss_load(engine, table.ptr(), size_t(table.size()), user_agent) == 0;
	ERR_FAIL_COND_V_MSG(!ok, false, "CssSurface: the CSS table does not fit this engine version. Build the app again.");
	return true;
}

void CssSurface::set_environment(Vector2 viewport, bool dark, bool reduced_motion, bool hover) {
	vgcss_set_env(engine, viewport.x, viewport.y, dark, reduced_motion, hover);
}

int64_t CssSurface::apply(const PackedByteArray &batch) {
	const int32_t count = vgcss_apply(engine, batch.ptr(), size_t(batch.size()));
	ERR_FAIL_COND_V_MSG(count < 0, -1, "CssSurface: malformed change batch.");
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
}

Rect2 CssSurface::get_element_rect(int64_t id) const {
	float r[4];
	return vgcss_rect(engine, uint32_t(id), r) ? Rect2(r[0], r[1], r[2], r[3]) : Rect2(0, 0, -1, -1);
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
	ClassDB::bind_method(D_METHOD("apply", "batch"), &CssSurface::apply);
	ClassDB::bind_method(D_METHOD("restyle"), &CssSurface::restyle);
	ClassDB::bind_method(D_METHOD("update_layout"), &CssSurface::update_layout);
	ClassDB::bind_method(D_METHOD("paint"), &CssSurface::paint);
	ClassDB::bind_method(D_METHOD("get_element_rect", "id"), &CssSurface::get_element_rect);
	ClassDB::bind_method(D_METHOD("take_stats"), &CssSurface::take_stats);
	ClassDB::bind_method(D_METHOD("get_heap_bytes"), &CssSurface::get_heap_bytes);
}

} // namespace godot
