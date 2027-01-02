#pragma once

#include "blurs.h"
#include "core.h"
#include "fonts.h"
#include "semantics.h"
#include "shapes.h"
#include "text_cache.h"

#include <godot_cpp/classes/control.hpp>
#include <godot_cpp/classes/input_event.hpp>
#include <godot_cpp/classes/input_event_with_modifiers.hpp>
#include <godot_cpp/classes/text_server.hpp>
#include <godot_cpp/classes/texture2d.hpp>
#include <godot_cpp/templates/hash_map.hpp>

#include <deque>
#include <memory>
#include <optional>
#include <utility>
#include <vector>

namespace godot {

class CssSlot;

/// Shows one CSS document. The Rust core decides, this class shapes and draws.
class CssSurface : public Control {
	GDCLASS(CssSurface, Control)

	/// A text that wraps to one width.
	struct Lines {
		TextServer *ts;
		/// As the engine asked. All widths that the text fits into without a break are infinite.
		float width = 0.0f;
		uint32_t flags = 0;
		/// Without the handles.
		std::vector<VgcssSeg> parts;
		/// The text of each part, or none for a box. Empty until it is known that the lines show.
		std::vector<RID> shaped;

		explicit Lines(TextServer *server) :
				ts(server) {}
		~Lines() { forget_texts(); }
		Lines(const Lines &) = delete;
		Lines &operator=(const Lines &) = delete;
		void forget_texts();
	};
	/// A shaped text. Elements with the same text share it.
	struct Paragraph {
		struct RunInfo {
			int64_t start = 0;
			int64_t length = 0;
			float scale = 1.0f;
			float letter_spacing = 0.0f;
			/// As in `Segment`.
			bool dense = false;
			float width = 0.0f;
			bool object = false;
			/// `white-space` of an inline element does not let it wrap.
			bool holds = false;
			/// `font-size`.
			float size = 0.0f;
		};
		/// A place where a line can end.
		struct Stop {
			/// The next line starts here, and this line without the white space at its end ends there.
			int64_t next = 0;
			int64_t end = 0;
			/// Both places in CSS pixels from the start of the paragraph.
			float next_x = 0.0f;
			float end_x = 0.0f;
			bool hard = false;
			/// What the punctuation at the end can give away when the line is too long.
			float spare = 0.0f;
		};
		TextServer *ts;
		RID shaped;
		/// The same text before Godot looked for the ends of its lines, if that is another one: Godot adds glyphs then, and an
		/// element that does not wrap must not see them.
		RID whole;
		std::vector<RunInfo> runs;
		float natural = 0.0f;
		/// Only letters that are as wide at the end of a line as in the middle of it.
		bool plain = true;
		/// Bits of `Letter` for each character.
		std::vector<uint8_t> letters;
		/// The texts and boxes, for a paragraph with edges of inline elements: those have no say in where a line ends.
		struct Piece {
			String text;
			TypedArray<RID> chain;
			int64_t size = 0;
			String language;
		};
		std::vector<Piece> pieces;
		bool breaks = false;
		/// Found when the text first wraps, for the `word-break` in `stops_for`.
		std::vector<Stop> stops;
		/// Where a line could also end, were it not for `keep-all`.
		std::vector<int64_t> kept;
		uint32_t stops_for = UINT32_MAX;
		/// First and last places where no line ends because of `white-space`, in the order of the text.
		std::vector<std::pair<int64_t, int64_t>> held;

		/// The last widths that were asked for, the newest first.
		std::vector<std::shared_ptr<Lines>> wraps;

		explicit Paragraph(TextServer *server) :
				ts(server) {}
		~Paragraph();
		Paragraph(const Paragraph &) = delete;
		Paragraph &operator=(const Paragraph &) = delete;
		bool is_held(int64_t at) const;
		/// About what Godot and this class need for it.
		size_t bytes() const;
	};
	using Texts = TextCache<Paragraph>;
	/// A text of one element.
	struct TextUse {
		Texts::Use text;
		/// The lines that show, and their parts in `segments`.
		std::shared_ptr<Lines> lines;
		std::vector<uint32_t> segments;
	};
	struct Segment {
		RID shaped;
		float scale = 1.0f;
		float letter_spacing = 0.0f;
		/// Shaped for a dense screen: see `Fonts::Cut`.
		bool dense = false;
		bool owned = false;
	};
	struct Item {
		RID rid;
		/// Clipped child item that holds text and children when the box clips.
		RID content;
		/// Parent of `content` when the box has round corners: its drawing says where the content shows.
		RID cut;
		/// Parent of `rid` when the box has a mask: its drawing says with its alpha what of the box shows.
		RID mask;
		bool hidden = false;
		/// The engine does not know it any more, see `sweep`.
		bool gone = false;
		/// The item that this one is in, or 0.
		uint32_t parent = 0;
		/// Where drawing goes now: 0 the box, 1 `mask`, 2 `cut`, 3 `content`.
		uint32_t part = 0;
		/// Textures of drawings that move, in the order of the drawing, and how many are in use.
		std::vector<std::pair<RID, Vector2i>> moving;
		size_t moving_used = 0;
		/// Blurred pictures that it draws.
		std::vector<std::shared_ptr<Blurs::Blurred>> blurred;

		RID canvas() const { return part == 1 ? mask : (part == 2 ? cut : (part == 3 ? content : rid)); }
	};

	VgcssEngine *engine = nullptr;
	Ref<TextServer> ts;
	std::unique_ptr<Fonts> fonts;
	Texts texts;
	std::vector<TextUse> paragraphs;
	std::vector<uint32_t> free_paragraphs;
	std::vector<Segment> segments;
	std::vector<uint32_t> free_segments;
	std::vector<Item> items;
	/// Clips the page to the window. The clip of an item moves with a transform of its box, also with one of `<html>`.
	RID window;
	std::vector<uint32_t> free_items;
	/// What is gone and waits for `sweep`. The items in the order in which they went.
	std::deque<uint32_t> old_items;
	std::vector<uint32_t> old_paragraphs;
	/// `work_after_draw` runs after the next picture. And the frame that asked for it, or that did the last part without a picture.
	bool work_queued = false;
	uint64_t work_asked = 0;
	Shapes shapes;
	Blurs blurs;
	/// The frame that last made blurred pictures.
	uint64_t blurred_in = 0;
	/// Physical pixels for each CSS pixel.
	float pixel_ratio = 1.0f;
	/// Takes an event as JSON and returns whether its default is prevented.
	Callable listener;
	/// Loads the pictures of `background-image`.
	Callable backdrop_listener;
	/// What the engine last asked of the keyboard. It waits until the engine call returned, because the focus of Godot
	/// calls scripts.
	struct Typing {
		bool active = false;
		bool restart = false;
		uint32_t kind = 0;
		String text;
		uint32_t selection[2] = {};
		Rect2 caret;
	};
	std::optional<Typing> typing;
	/// Another window has the keyboard. False for a window that never had it, as in the text fields of Godot: a popup gets its keys
	/// through the window under it.
	bool keyboard_elsewhere = false;
	/// Pressed mouse buttons, as `MouseEvent.buttons`. A move tells them too, and it can know of a release before its event is here.
	uint32_t buttons = 0;
	/// Those that went down here and whose release did not come yet.
	uint32_t held = 0;
	/// Those of them that Godot does not give to the surface any more, see `_input`.
	uint32_t dropped = 0;
	bool render_queued = false;
	/// When `glide` was first called in the frame `busy_in`, or showed its last picture there, in milliseconds.
	double busy_since = 0.0;
	uint64_t busy_in = UINT64_MAX;
	/// In `glide`: no script may run.
	bool gliding = false;
	/// `glide` showed what this frame changed so far.
	bool glided = false;
	/// Calls of `pump` that did not return yet.
	uint32_t pumping = 0;
	/// The frame that Godot drew last.
	uint64_t drawn_in = 0;
	/// Whether a canvas item is another one than at the last `picture_changed`.
	bool changed = false;
	Semantics semantics;
	/// A screen reader listens.
	bool telling = false;
	/// The document may be another one than `semantics` knows.
	bool untold = false;
	/// When it last read the document, in seconds.
	double told_at = 0.0;
	/// The last gesture of the window, see `watch_gesture`.
	Ref<InputEvent> gesture;
#ifdef ANDROID_ENABLED
	/// Those that are down here, a bit for each index.
	uint32_t fingers = 0;
#endif
	/// Pictures and controls of the elements, by their id.
	HashMap<uint32_t, Ref<Texture2D>> pictures;
	HashMap<uint32_t, CssSlot *> slots;
	/// Removed elements. Their controls leave after the batch, because that can call a script.
	std::vector<uint32_t> gone;

	void pump();
	void make_blurs();
	void render();
	void queue_render();
	size_t waiting() const;
	void sweep(bool everything = false);
	void work_after_draw();
	void godot_draws();
	void show_now();
	bool can_show_now() const;
	void paint_late();
	void send_pointer(uint32_t phase, int32_t id, uint32_t kind, Vector2 at, int32_t button, uint32_t pressed, uint32_t modifiers);
	void forget_buttons();
	float point() const;
	void watch_gestures(bool on);
	void watch_gesture(const Ref<InputEvent> &event);
	void touch_clock();
	void tell_changes();
	void access_action(const Variant &data, int64_t id, int64_t action);
	void text_input(const VgcssTextInput &input);
	void follow_typing();
	template <typename F>
	void nested(F &&call);

	VgcssHost make_host();
	uint32_t add_segment(const Segment &segment);
	void drop_segments(TextUse &use);
	RID canvas_of(uint32_t item) const;
	void draw_square(RID canvas, const Rect2 &rect, const VgcssBox &box);
	void draw_rounded(RID canvas, const Rect2 &rect, const VgcssBox &box);

	float advance(const RID &shaped) const;
	Dictionary opentype_features(uint32_t bits) const;
	float place_in(const Paragraph &paragraph, int64_t at) const;
	PackedInt32Array line_ends(Paragraph &paragraph) const;
	float spare_at(const Paragraph &paragraph, int64_t end) const;
	float given_away(const Paragraph &paragraph, const std::pair<int64_t, int64_t> &line, float limit) const;
	void find_stops(Paragraph &paragraph, uint32_t flags) const;
	int64_t place_for_mark(const Paragraph &paragraph, int64_t from, int64_t to) const;
	void greedy_lines(const Paragraph &paragraph, float limit, uint32_t flags, std::vector<std::pair<int64_t, int64_t>> &out) const;
	void choose_lines(const Paragraph &paragraph, float limit, uint32_t flags, std::vector<std::pair<int64_t, int64_t>> &out) const;
	std::string key_of(const VgcssRun *runs, size_t count) const;
	uint32_t shape(const VgcssRun *runs, size_t count, float *width);
	void shape_text(Paragraph &paragraph, const VgcssRun *runs, size_t count);
	std::shared_ptr<Lines> lines_for(Paragraph &paragraph, float width, uint32_t flags);
	void break_lines(Paragraph &paragraph, Lines &lines);
	size_t wrap(uint32_t id, float width, uint32_t flags, VgcssSeg *out, size_t capacity);
	void free_paragraph(uint32_t id);
	float cut_segment(uint32_t segment, float width, bool keep_one);
	float caret_x(uint32_t segment_id, uint32_t character) const;
	uint32_t hit_char(uint32_t segment_id, float x) const;
	uint32_t hit_whole(uint32_t segment_id, uint32_t count, float x) const;
	uint32_t hit_in(const RID &shaped, const Segment &segment, float x) const;
	std::vector<std::array<float, 2>> selection_of(uint32_t segment_id, uint32_t start, uint32_t end) const;
	void update_item(uint32_t id, const VgcssItemState &state);
	void draw_box(uint32_t id, const VgcssBox &box);
	void pick_color(uint32_t element, const String &value);
	void color_picked(const Color &color, uint32_t element);
	void color_chosen(uint32_t element, Object *popup);
	static void free_item_rids(const Item &item);
	void drop_item(uint32_t id);
	void draw_text(uint32_t id, uint32_t segment, Vector2 position, Color color);
	void draw_blurred(uint32_t id, uint32_t element, const Blurs::Look &look);
	void draw_picture(uint32_t id, const Ref<Texture2D> &texture, const Rect2 &rect, const Rect2 &part, const float (*radius)[2]);
	void place_slots();
	void drop_slot(uint32_t id);
	void let_go();

protected:
	static void _bind_methods();
	void _notification(int what);

public:
	CssSurface();
	~CssSurface() override;

	/// Registers font data for a family. Variable fonts get a `wght` axis. `unicode_range` is empty for every character.
	void add_font(const String &family, const PackedByteArray &data, const String &unicode_range);
	void add_font_file(const String &family, const String &path, const String &unicode_range);
	void warm_fonts(const String &languages);
	bool load_table(const PackedByteArray &table, bool user_agent);
	/// Forgets every table, so that new ones can take their place on the same page.
	void clear_tables();
	void set_environment(Vector2 viewport, bool dark, bool reduced_motion, bool hover);
	void set_scrollbars(bool shows);
	/// What content does past its end: 0 nothing, 1 stretches, 2 springs back. The platform decides at first.
	void set_edge_effect(int64_t effect);
	/// Physical pixels for each CSS pixel, and the safe area: top, right, bottom, left.
	void set_screen(double ratio, const Vector4 &safe_area);
	/// For the middle of a script that takes long: moves what needs no script, and shows it. Returns at once when the picture is new
	/// enough or nothing moves.
	void glide();
	/// Applies a batch of tree changes. Returns the number of operations, or -1.
	int64_t apply(const PackedByteArray &numbers, const String &texts);
	void restyle();
	void update_layout();
	void paint();
	void flush_shapes();
	Rect2 get_element_rect(int64_t id) const;
	/// Four numbers for each line of inline content.
	PackedFloat32Array get_line_rects(int64_t id) const;
	/// For each piece of a text of the page with one font: the text, the family, the weight and whether it is drawn thicker.
	/// The family is empty for letters without a glyph.
	Array get_used_fonts() const;
	Dictionary take_stats();

	void _gui_input(const Ref<InputEvent> &event) override;
	void _input(const Ref<InputEvent> &event) override;
	bool _has_point(const Vector2 &point) const override;
	RID _get_focused_accessibility_element() const override;

	void set_event_listener(const Callable &callable);
	void set_backdrop_listener(const Callable &callable);
	void set_backdrop(int64_t id, const Ref<Texture2D> &texture, Vector2 size);
	void ask_for_backdrops();
	void listen(int64_t id, const String &type, bool on);
	void set_pointer_capture(int64_t id, int64_t pointer, bool on);
	/// `focus_visible` is 0 or 1, or -1 when the last input device decides.
	bool focus_element(int64_t id, int64_t focus_visible, bool prevent_scroll);
	void blur_element();
	int64_t get_focused_element() const;
	int64_t hit_test(Vector2 at) const;
	bool covers(Vector2 at) const;
	Rect2 get_caret_rect() const;
	/// From the surface to the pixels of its native window, as `DisplayServer` counts them for an input method. `get_screen_transform()`
	/// also has the place of the window on the screen when `gui_embed_subwindows` is off.
	Transform2D get_window_transform() const;
	/// NaN keeps an axis. `behavior` is 0 as in CSS, 1 instant, 2 smooth.
	bool scroll_element_to(int64_t id, Vector2 to, int64_t behavior);
	void scroll_element_into_view(int64_t id, int64_t block, int64_t inline_axis, bool smooth);
	/// `offsetParent`, then the 12 numbers of `BoxMetrics` in their order.
	PackedFloat32Array get_metrics(int64_t id);
	void show_top_layer(int64_t id, int64_t kind);
	void hide_top_layer(int64_t id);
	/// The back button or gesture. Returns false when the application should handle it.
	bool go_back();
	/// Value, selection start and selection end; empty for other elements.
	Array get_text_state(int64_t id);
	void set_text_value(int64_t id, const String &value);
	void set_text_selection(int64_t id, int64_t start, int64_t end);
	void edit_text(int64_t id, const String &input_type, const String &text);
	/// Where the selection of the page began, and where it ends: each a node and a place in it, as in the DOM. Empty without one.
	PackedInt32Array get_selection() const;
	/// Two times 0 for the nodes takes the selection away.
	void set_selection(int64_t anchor, int64_t anchor_offset, int64_t focus, int64_t focus_offset);
	/// Where a caret at a place stands. The width is negative without one.
	Rect2 get_caret_at(int64_t node, int64_t offset);
	/// The place in the text at a point, a node and an offset. Empty without one.
	PackedInt32Array get_place_at(Vector2 at);
	/// The place that a key moves the caret to, see `vgcss_step_text`. Empty at the end of the text.
	PackedInt32Array step_text(int64_t node, int64_t offset, int64_t step, bool forward, double goal);
	/// The selected text as it goes to the clipboard.
	String get_selected_text();
	/// Four numbers for each box of the text between two places, in the viewport.
	PackedFloat32Array get_text_rects(int64_t start, int64_t start_offset, int64_t end, int64_t end_offset);
	/// Resolved value of a property. `pseudo` is 0 for the element, 1 for `::before`, 2 for `::after`.
	String get_computed_value(int64_t id, const String &property, int64_t pseudo);
	/// What a screen reader gets, in the order of the reading: for each element `id`, `parent`, `role`, `name`, `description`, `value`,
	/// `flags`, `rect` and more. For tests and tools.
	Array get_accessibility_tree();
	/// Shows a texture in the content box of an element; null takes it away.
	void set_texture(int64_t id, const Ref<Texture2D> &texture);
	/// Keeps a control on the content box of an element. The caller still owns it.
	void set_control(int64_t id, Control *control);
	int64_t get_heap_bytes() const;
};

} // namespace godot
