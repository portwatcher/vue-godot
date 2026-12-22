#pragma once

#include "core.h"

#include <godot_cpp/classes/control.hpp>
#include <godot_cpp/classes/style_box_flat.hpp>
#include <godot_cpp/classes/text_server.hpp>
#include <godot_cpp/templates/hash_map.hpp>

#include <string>
#include <unordered_map>
#include <vector>

namespace godot {

/// Shows one CSS document. The Rust core decides, this class shapes and draws.
class CssSurface : public Control {
	GDCLASS(CssSurface, Control)

	struct Face {
		String family;
		PackedByteArray data;
	};
	/// A family list at one weight and slant, with metrics for a size of 1 px.
	struct Font {
		std::vector<RID> chain;
		float ascent = 0.0f;
		float descent = 0.0f;
	};
	struct Paragraph {
		struct RunInfo {
			int64_t start = 0;
			int64_t length = 0;
			float scale = 1.0f;
			float letter_spacing = 0.0f;
			float width = 0.0f;
			bool object = false;
		};
		RID shaped;
		std::vector<RunInfo> runs;
		std::vector<uint32_t> segments;
		float natural = 0.0f;
		bool breaks = false;
	};
	struct Segment {
		RID shaped;
		float scale = 1.0f;
		float letter_spacing = 0.0f;
		bool owned = false;
	};
	struct Item {
		RID rid;
		/// Clipped child item that holds text and children when the box clips.
		RID content;
		Vector2 scroll;
	};

	VgcssEngine *engine = nullptr;
	Ref<TextServer> ts;
	std::vector<Face> faces;
	std::vector<Font> fonts;
	std::vector<Paragraph> paragraphs;
	std::vector<uint32_t> free_paragraphs;
	std::vector<Segment> segments;
	std::vector<uint32_t> free_segments;
	std::vector<Item> items;
	std::vector<uint32_t> free_items;
	std::unordered_map<std::string, Ref<StyleBoxFlat>> boxes;

	VgcssHost make_host();
	uint32_t add_segment(const Segment &segment);
	void drop_segments(Paragraph &paragraph);
	RID canvas_of(uint32_t item) const;
	void draw_flat(RID canvas, const Rect2 &rect, const VgcssBox &box, float shadow);

	float advance(const RID &shaped) const;
	uint32_t font(const String &family, int weight, bool italic);
	RID cut(const Face &face, int weight, bool italic);
	uint32_t shape(const VgcssRun *runs, size_t count, float *width);
	size_t wrap(uint32_t id, float width, uint32_t flags, VgcssSeg *out, size_t capacity);
	void free_paragraph(uint32_t id);
	void update_item(uint32_t id, const VgcssItemState &state);
	void draw_box(uint32_t id, const VgcssBox &box);
	void draw_text(uint32_t id, uint32_t segment, Vector2 position, Color color);

protected:
	static void _bind_methods();

public:
	CssSurface();
	~CssSurface() override;

	/// Registers font data for a family. Variable fonts get a `wght` axis.
	void add_font(const String &family, const PackedByteArray &data);
	bool load_table(const PackedByteArray &table, bool user_agent);
	void set_environment(Vector2 viewport, bool dark, bool reduced_motion, bool hover);
	/// Applies a batch of tree changes. Returns the number of operations, or -1.
	int64_t apply(const PackedByteArray &batch);
	void restyle();
	void update_layout();
	void paint();
	Rect2 get_element_rect(int64_t id) const;
	Dictionary take_stats();
	int64_t get_heap_bytes() const;
};

} // namespace godot
