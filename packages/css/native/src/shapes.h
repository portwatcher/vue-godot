#pragma once

#include <godot_cpp/classes/image.hpp>
#include <godot_cpp/classes/rendering_server.hpp>
#include <godot_cpp/templates/hash_map.hpp>
#include <godot_cpp/variant/color.hpp>
#include <godot_cpp/variant/packed_byte_array.hpp>
#include <godot_cpp/variant/rect2.hpp>
#include <godot_cpp/variant/rid.hpp>
#include <godot_cpp/variant/string.hpp>

#include <array>
#include <map>
#include <memory>
#include <vector>

namespace godot {

/// Draws rounded boxes, rings, blurred shadows and SVG documents.
///
/// Each shape is a white mask with smooth edges in a shared texture, made once at the resolution of the screen. A box is
/// then one nine-patch: Godot draws thousands of them from one texture in few draw calls, and a new box uploads nothing.
class Shapes {
public:
	/// Lengths in physical pixels. x and y radius of the corners: top left, top right, bottom right, bottom left. Sides: top, right, bottom, left.
	struct Look {
		std::array<std::array<float, 2>, 4> radius = {};
		/// The widths of a ring. All zero for a filled shape.
		std::array<float, 4> border = {};
		/// Which sides of a ring to draw: 1, 2, 4, 8.
		uint32_t sides = 15;
		/// Standard deviation of the blur.
		float blur = 0.0f;
	};

	/// A rounded box, in the coordinates of the item, in which a shape does not show.
	struct Hole {
		Rect2 rect;
		float radius[4][2] = {};
	};

	~Shapes();
	/// Draws a shape of `rect`, given in the coordinates of the item. `ratio` is the number of physical pixels for each unit.
	void draw(RID item, const Rect2 &rect, float ratio, const Look &look, const Color &color, const Hole *hole = nullptr);
	/// Draws an SVG document, made once at its own size. With a `tone` only its alpha counts.
	void draw_vector(RID item, const Rect2 &rect, const String &markup, const Color *tone);
	/// Draws one moment of an SVG document that moves into `slot`: the texture of the caller and its size.
	void draw_moving(RID item, const Rect2 &rect, const String &markup, const Color *tone, std::pair<RID, Vector2i> &slot);
	/// Sends new masks to the GPU. Call it after the last `draw` of a frame.
	void flush();
	/// Too many looks were used, for example by an animation. After `clear` every item must be drawn again.
	bool is_full() const;
	void clear();

private:
	/// All numbers in 1/8 pixel: radii, borders, sides, blur, and the size on an axis that cannot stretch, else 0.
	using Key = std::array<int32_t, 16>;
	struct Mask {
		RID texture;
		/// Width and height of the texture.
		float page = 0.0f;
		Rect2 region;
		/// What does not stretch, with the transparent edge.
		Vector2 begin;
		Vector2 end;
		/// Transparent texels around the shape.
		float pad = 0.0f;
	};
	struct Page {
		RID texture;
		int size = 0;
		PackedByteArray data;
		/// Shelf packing.
		int x = 0;
		int y = 0;
		int shelf = 0;
		bool changed = false;
	};

	std::map<Key, Mask> masks;
	/// Drawings of one colour are masks too. The others have a texture of their own.
	HashMap<String, Mask> drawings;
	/// This frame's pictures of documents that move: many elements can show the same one.
	HashMap<String, Ref<Image>> moments;
	std::vector<RID> textures;
	std::vector<Page> pages;

	Mask make(const Look &look, const std::array<float, 2> &exact);
	void store(Mask &mask, const std::vector<float> &alpha, int width, int height);
};

} // namespace godot
