// C ABI of the Rust core. Keep in step with core/src/ffi.rs and core/src/host.rs.
#pragma once

#include <cstddef>
#include <cstdint>

extern "C" {

struct VgcssRgba {
	float r, g, b, a;
};

struct VgcssRun {
	const uint8_t *text;
	size_t length;
	uint32_t font;
	float size;
	float letter_spacing;
	float width;
	uint32_t features;
};

struct VgcssSeg {
	uint32_t line;
	uint32_t run;
	float x;
	float width;
	uint32_t handle;
	uint32_t start;
	uint32_t end;
};

struct VgcssBox {
	float x, y, w, h;
	/// x and y radius of each corner, clockwise from the top left one.
	float radius[4][2];
	VgcssRgba fill;
	float border[4];
	VgcssRgba border_color[4];
	float blur;
	float spread;
	/// Only the shadow of the box, with the colour in `fill`.
	bool shadow;
	/// The shadow does not show inside the box that throws it, whose top left corner is at `from`.
	bool hollow;
	float from[2];
};

struct VgcssItemState {
	uint32_t parent;
	int32_t index;
	float matrix[6];
	float opacity;
	uint32_t clip;
	float clip_rect[4];
	uint32_t masked;
	float scroll[2];
	float scale[2];
	/// The item is in the box of its parent and not in the content: above it, not moved and not cut with it.
	uint32_t above;
};

struct VgcssTextInput {
	bool active;
	bool restart;
	uint32_t kind;
	const uint8_t *text;
	size_t length;
	uint32_t selection[2];
	float caret[4];
};

struct VgcssHost {
	void *user;
	uint32_t (*font)(void *, const uint8_t *, size_t, uint16_t, bool, const uint8_t *, size_t);
	void (*font_metrics)(void *, uint32_t, float, float *);
	uint32_t (*shape)(void *, const VgcssRun *, size_t, float *);
	size_t (*wrap)(void *, uint32_t, float, uint32_t, VgcssSeg *, size_t);
	void (*free_paragraph)(void *, uint32_t);
	uint32_t (*new_item)(void *);
	void (*free_item)(void *, uint32_t);
	void (*update_item)(void *, uint32_t, const VgcssItemState *);
	void (*clear_item)(void *, uint32_t);
	void (*draw_box)(void *, uint32_t, const VgcssBox *);
	void (*draw_text)(void *, uint32_t, uint32_t, float, float, const VgcssRgba *);
	void (*draw_rect)(void *, uint32_t, const float *, const VgcssRgba *);
	void (*draw_polygon)(void *, uint32_t, const float (*)[2], size_t, const VgcssRgba *);
	float (*caret_x)(void *, uint32_t, uint32_t);
	uint32_t (*hit_char)(void *, uint32_t, float);
	size_t (*breaks)(void *, const uint8_t *, size_t, bool, uint32_t *, size_t);
	size_t (*clipboard_get)(void *, uint8_t *, size_t);
	void (*clipboard_set)(void *, const uint8_t *, size_t);
	void (*text_input)(void *, const VgcssTextInput *);
	void (*draw_picture)(void *, uint32_t, uint32_t, const float *, const float *, const float (*)[2]);
	void (*let_go)(void *, uint32_t);
	void (*draw_mesh)(void *, uint32_t, const float (*)[2], const VgcssRgba *, size_t);
	void (*draw_vector)(void *, uint32_t, const uint8_t *, size_t, const float *, const VgcssRgba *, bool);
	/// What the drawing that follows belongs to: 0 the item, 1 its mask, 2 the shape that cuts its content.
	void (*mask)(void *, uint32_t, uint32_t);
	void (*pick_color)(void *, uint32_t, const uint8_t *, size_t);
	float (*cut)(void *, uint32_t, float, bool);
	/// Item, element, standard deviation, box, place and visible part of the picture, its corners.
	void (*draw_blurred)(void *, uint32_t, uint32_t, float, const VgcssBox *, const float *, const float *, const float (*)[2]);
	void (*show_item)(void *, uint32_t, bool);
	/// As `hit_char`, for a part that `cut` made shorter: its number of characters before that comes first.
	uint32_t (*hit_whole)(void *, uint32_t, uint32_t, float);
	/// Left and right of the characters from one to another. Text in two directions can have several pairs.
	size_t (*selection)(void *, uint32_t, uint32_t, uint32_t, float (*)[2], size_t);
};

struct VgcssStats {
	uint32_t styled, shared, boxes_built, measured, painted, nodes, looked;
};

/// As `AccessNode` in `access.rs`.
struct VgcssAccessNode {
	/// The same number means that nothing of the node changed.
	uint64_t hash;
	/// Value, minimum, maximum and step.
	double numbers[4];
	uint32_t id;
	uint32_t parent;
	/// Number of `AccessibilityServer.AccessibilityRole`.
	uint32_t role;
	uint32_t flags;
	float rect[4];
	float scroll[4];
	/// Start and length of the name, description, value, placeholder, language, role description and address.
	uint32_t texts[7][2];
	int32_t place[2];
	uint32_t level;
	uint32_t live;
	uint32_t popup;
	uint32_t unused;
};

struct VgcssEngine;

VgcssEngine *vgcss_new(const VgcssHost *);
void vgcss_free(VgcssEngine *);
int32_t vgcss_load(VgcssEngine *, const uint8_t *, size_t, bool user_agent);
void vgcss_clear_tables(VgcssEngine *);
void vgcss_set_env(VgcssEngine *, float width, float height, bool dark, bool reduced_motion, bool hover);
void vgcss_set_scrollbars(VgcssEngine *, bool shows);
void vgcss_set_edge_effect(VgcssEngine *, uint32_t effect);
void vgcss_set_screen(VgcssEngine *, float pixel_ratio, const float *safe_area);
int32_t vgcss_apply(VgcssEngine *, const uint8_t *numbers, size_t length, const uint8_t *texts, size_t texts_length);
void vgcss_restyle(VgcssEngine *);
void vgcss_update(VgcssEngine *);
void vgcss_paint(VgcssEngine *);
bool vgcss_is_late(const VgcssEngine *);
void vgcss_paint_late(VgcssEngine *);
void vgcss_repaint(VgcssEngine *);
bool vgcss_rect(const VgcssEngine *, uint32_t id, float *out);
size_t vgcss_line_rects(const VgcssEngine *, uint32_t id, float (*out)[4], size_t capacity);
VgcssStats vgcss_stats(VgcssEngine *);
void vgcss_time(VgcssEngine *, double now);
void vgcss_pointer(VgcssEngine *, uint32_t phase, int32_t id, uint32_t kind, float x, float y, int32_t button, uint32_t buttons, uint32_t modifiers);
uint32_t vgcss_cursor(const VgcssEngine *);
void vgcss_cancel_pointers(VgcssEngine *);
void vgcss_wheel(VgcssEngine *, float x, float y, float dx, float dy, bool notch, uint32_t modifiers);
void vgcss_set_android_keyboard(VgcssEngine *, bool on);
void vgcss_key(VgcssEngine *, bool down, uint32_t keycode, uint32_t physical, uint32_t unicode, bool repeat, uint32_t modifiers);
void vgcss_compose(VgcssEngine *, const uint8_t *data, size_t length, uint32_t caret);
void vgcss_frame(VgcssEngine *, double now);
bool vgcss_is_draft(VgcssEngine *);
void vgcss_glide(VgcssEngine *, double now);
void vgcss_observe(VgcssEngine *);
bool vgcss_next_event(VgcssEngine *, const uint8_t **data, size_t *length);
void vgcss_answer(VgcssEngine *, bool prevented);
void vgcss_begin_events(VgcssEngine *);
void vgcss_end_events(VgcssEngine *);
void vgcss_listen(VgcssEngine *, uint32_t id, const uint8_t *kind, size_t length, bool on);
void vgcss_capture(VgcssEngine *, uint32_t id, int32_t pointer, bool on);
bool vgcss_focus(VgcssEngine *, uint32_t id, int32_t visible, bool prevent_scroll);
void vgcss_blur(VgcssEngine *);
uint32_t vgcss_focused(VgcssEngine *);
uint32_t vgcss_hit_test(VgcssEngine *, float x, float y);
bool vgcss_covers(VgcssEngine *, float x, float y);
bool vgcss_caret(VgcssEngine *, float *out);
bool vgcss_scroll_to(VgcssEngine *, uint32_t id, float x, float y, uint32_t behavior);
void vgcss_scroll_into_view(VgcssEngine *, uint32_t id, uint32_t block, uint32_t inline_axis, bool smooth);
uint32_t vgcss_metrics(VgcssEngine *, uint32_t id, float *out);
void vgcss_show_top_layer(VgcssEngine *, uint32_t id, uint32_t kind);
void vgcss_hide_top_layer(VgcssEngine *, uint32_t id);
bool vgcss_go_back(VgcssEngine *);
/// The document for a screen reader. It stays valid until the next call.
size_t vgcss_access_tree(VgcssEngine *, const VgcssAccessNode **nodes, const uint8_t **text);
void vgcss_access_action(VgcssEngine *, uint32_t id, uint32_t action, double x, double y, const uint8_t *data, size_t length);
bool vgcss_text_state(VgcssEngine *, uint32_t id, const uint8_t **data, size_t *length, uint32_t *selection);
/// A colour that the user chose, `#rrggbb`. `over` ends the choice; the text can then be empty.
void vgcss_picked(VgcssEngine *, uint32_t id, const uint8_t *data, size_t length, bool over);
void vgcss_set_text_state(VgcssEngine *, uint32_t id, const uint8_t *data, size_t length, int32_t start, int32_t end);
/// False for an unknown `kind`, which is an `InputEvent.inputType`.
bool vgcss_edit_text(VgcssEngine *, uint32_t id, const uint8_t *kind, size_t kind_length, const uint8_t *data, size_t length);
/// Something of the page is selected.
bool vgcss_has_selection(const VgcssEngine *);
/// Where the selection of the page began and where it ends, each a node and a place in it: UTF-16 units of a text, or children.
bool vgcss_selection(const VgcssEngine *, uint32_t *ends);
/// Without two nodes of the document nothing is selected.
void vgcss_set_selection(VgcssEngine *, const uint32_t *ends);
/// Where a caret at a place stands in the viewport. False without one.
bool vgcss_caret_at(VgcssEngine *, const uint32_t *place, float *rect);
/// The place in the text at a point of the viewport. False without one.
bool vgcss_place_at(VgcssEngine *, float x, float y, uint32_t *place);
/// Moves a place: 0 letter, 1 word, 2 line, 3 end of the line, 4 end of the text. `goal` is a column, or NaN. False at the end.
bool vgcss_step_text(VgcssEngine *, uint32_t *place, uint32_t step, bool forward, float goal);
void vgcss_selected_text(VgcssEngine *, const uint8_t **data, size_t *length);
size_t vgcss_text_rects(VgcssEngine *, const uint32_t *ends, float (*out)[4], size_t capacity);
void vgcss_computed(VgcssEngine *, uint32_t id, const uint8_t *name, size_t name_length, uint32_t pseudo, const uint8_t **data, size_t *length);
bool vgcss_set_picture(VgcssEngine *, uint32_t id, float width, float height);
bool vgcss_next_backdrop(VgcssEngine *, const uint8_t **data, size_t *length);
bool vgcss_set_backdrop(VgcssEngine *, uint32_t id, float width, float height);
bool vgcss_set_control(VgcssEngine *, uint32_t id, bool on);
uint32_t vgcss_slot(const VgcssEngine *, uint32_t id, float *out);
size_t vgcss_sweep(VgcssEngine *, size_t most);
size_t vgcss_heap_bytes();
}

namespace vgcss {
constexpr uint32_t WRAP_ANYWHERE = 1;
constexpr uint32_t WRAP_COMMIT = 2;
constexpr uint32_t WRAP_KEEP_SPACES = 4;
constexpr uint32_t WRAP_BREAK_ALL = 8;
constexpr uint32_t WRAP_KEEP_ALL = 16;
constexpr uint32_t WRAP_BALANCE = 32;
constexpr uint32_t WRAP_PRETTY = 64;

/// Bits of `VgcssAccessNode::flags`.
constexpr uint32_t ACCESS_DISABLED = 1;
constexpr uint32_t ACCESS_CHECKABLE = 1 << 1;
constexpr uint32_t ACCESS_CHECKED = 1 << 2;
constexpr uint32_t ACCESS_SELECTABLE = 1 << 3;
constexpr uint32_t ACCESS_SELECTED = 1 << 4;
constexpr uint32_t ACCESS_EXPANDABLE = 1 << 5;
constexpr uint32_t ACCESS_EXPANDED = 1 << 6;
constexpr uint32_t ACCESS_MODAL = 1 << 7;
constexpr uint32_t ACCESS_REQUIRED = 1 << 8;
constexpr uint32_t ACCESS_READ_ONLY = 1 << 9;
constexpr uint32_t ACCESS_BUSY = 1 << 10;
constexpr uint32_t ACCESS_CLIPS = 1 << 11;
constexpr uint32_t ACCESS_NUMERIC = 1 << 12;
constexpr uint32_t ACCESS_MULTIPLE = 1 << 13;
constexpr uint32_t ACCESS_FOCUSABLE = 1 << 14;
constexpr uint32_t ACCESS_CLICKABLE = 1 << 15;
constexpr uint32_t ACCESS_ADJUSTABLE = 1 << 16;
constexpr uint32_t ACCESS_EDITABLE = 1 << 17;
} // namespace vgcss
