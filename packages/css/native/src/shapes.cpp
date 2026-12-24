#include "shapes.h"

#include "raster.h"

#include <algorithm>
#include <cmath>
#include <cstring>

namespace godot {

namespace {

constexpr int PAGE_TEXELS = 512;
constexpr size_t PAGE_LIMIT = 16;
constexpr size_t TEXTURE_LIMIT = 256;
constexpr float STEP = 8.0f;

int32_t quantized(float value) {
	return int32_t(std::lround(value * STEP));
}

/// The triangles of a nine-patch around a hole.
struct Around {
	PackedVector2Array points, uvs;
	PackedColorArray colors;
	PackedInt32Array indices;

	Rect2 target, region;
	Vector2 begin, end;
	float page;
	Color color;

	Around(const Rect2 &p_target, const Rect2 &p_region, const Vector2 &p_begin, const Vector2 &p_end, float p_page, const Color &p_color) :
			target(p_target), region(p_region), begin(p_begin), end(p_end), page(p_page), color(p_color) {}

	/// Where the stretched part begins and ends.
	std::array<float, 2> cuts(int axis) const { return { target.position[axis] + begin[axis], target.get_end()[axis] - end[axis] }; }

	void add(const Vector2 &point, float alpha) {
		Vector2 place;
		for (int axis = 0; axis < 2; axis++) {
			const float from = point[axis] - target.position[axis], to = target.get_end()[axis] - point[axis];
			const float stretched = target.size[axis] - begin[axis] - end[axis];
			if (from <= begin[axis] || stretched <= 0.0f) {
				place[axis] = region.position[axis] + from;
			} else if (to <= end[axis]) {
				place[axis] = region.get_end()[axis] - to;
			} else {
				place[axis] = region.position[axis] + begin[axis] + (from - begin[axis]) / stretched * (region.size[axis] - begin[axis] - end[axis]);
			}
		}
		points.push_back(point);
		uvs.push_back(place / page);
		colors.push_back(Color(color.r, color.g, color.b, color.a * alpha));
	}
	void quad(const Vector2 &a, const Vector2 &b, const Vector2 &c, const Vector2 &d, float far = 1.0f) {
		const int first = int(points.size());
		add(a, 1.0f);
		add(b, 1.0f);
		add(c, far);
		add(d, far);
		for (const int index : { 0, 1, 2, 0, 2, 3 }) {
			indices.push_back(first + index);
		}
	}
	/// What is between the line `a` to `b` and the edge of the target at `edge`, above or below.
	void column(Vector2 a, Vector2 b, float edge) {
		if (b.x - a.x <= 1e-4f) {
			return;
		}
		for (const float cut : cuts(0)) {
			if (cut > a.x + 1e-3f && cut < b.x - 1e-3f) {
				const Vector2 middle(cut, Math::lerp(a.y, b.y, (cut - a.x) / (b.x - a.x)));
				column(a, middle, edge);
				a = middle;
			}
		}
		const bool above = edge < MIN(a.y, b.y);
		std::array<float, 2> rows = cuts(1);
		if (!above) {
			std::swap(rows[0], rows[1]);
		}
		for (const float row : rows) {
			const bool between = above ? row > edge && row < MIN(a.y, b.y) : row < edge && row > MAX(a.y, b.y);
			if (between) {
				quad(Vector2(a.x, edge), Vector2(b.x, edge), Vector2(b.x, row), Vector2(a.x, row));
				edge = row;
			}
		}
		quad(Vector2(a.x, edge), Vector2(b.x, edge), b, a);
	}
	/// `pixel` is the size of a pixel of the screen, over which a round edge fades out.
	void cut(const Shapes::Hole &hole, float pixel) {
		const Vector2 low = target.position, high = target.get_end();
		// A shadow far away does not reach the box.
		const Rect2 box = hole.rect.intersection(target);
		if (!box.has_area()) {
			column(Vector2(low.x, high.y), high, low.y);
			return;
		}
		column(Vector2(low.x, high.y), Vector2(box.position.x, high.y), low.y);
		column(Vector2(box.get_end().x, high.y), high, low.y);
		for (const bool top : { true, false }) {
			// From left to right along the upper or the lower side: the line itself, and half a pixel outside and inside of it.
			std::vector<std::array<Vector2, 2>> line;
			for (const bool left : { true, false }) {
				const size_t corner = top ? (left ? 0 : 1) : (left ? 3 : 2);
				const Vector2 r(hole.radius[corner][0], hole.radius[corner][1]);
				const Vector2 at(left ? hole.rect.position.x + r.x : hole.rect.get_end().x - r.x, top ? hole.rect.position.y + r.y : hole.rect.get_end().y - r.y);
				const int steps = r.x > 0.0f && r.y > 0.0f ? std::clamp(int(std::ceil(std::max(r.x, r.y) / pixel * 0.5f)), 2, 48) : 0;
				for (int step = 0; step <= steps; step++) {
					const float angle = steps == 0 ? 0.0f : float(Math::PI) * 0.5f * (left ? 1.0f - float(step) / float(steps) : float(step) / float(steps));
					const Vector2 out((left ? -1.0f : 1.0f) * std::sin(angle), (top ? -1.0f : 1.0f) * std::cos(angle));
					// The straight sides lie on whole pixels.
					const float half = step == 0 || step == steps ? 0.0f : 0.5f * pixel;
					const auto inside = [&](const Vector2 &p) { return p.clamp(box.position, box.get_end()); };
					line.push_back({ inside(at + out * r + out * half), inside(at + out * r - out * half) });
				}
			}
			for (size_t i = 0; i + 1 < line.size(); i++) {
				const auto &a = line[i], &b = line[i + 1];
				column(a[0], b[0], top ? low.y : high.y);
				if (a[0] != a[1] || b[0] != b[1]) {
					quad(a[0], b[0], b[1], a[1], 0.0f);
				}
			}
		}
	}
};

/// Nothing for a document that Godot cannot read.
Ref<Image> rasterized(const String &markup) {
	Ref<Image> image;
	image.instantiate();
	if (image->load_svg_from_string(markup) != OK || image->is_empty()) {
		return Ref<Image>();
	}
	image->convert(Image::FORMAT_RGBA8);
	return image;
}

} // namespace

Shapes::~Shapes() {
	clear();
}

void Shapes::clear() {
	for (const Page &page : pages) {
		RenderingServer::get_singleton()->free_rid(page.texture);
	}
	for (const RID &texture : textures) {
		RenderingServer::get_singleton()->free_rid(texture);
	}
	textures.clear();
	pages.clear();
	masks.clear();
	drawings.clear();
}

bool Shapes::is_full() const {
	return pages.size() > PAGE_LIMIT || textures.size() > TEXTURE_LIMIT;
}

void Shapes::draw(RID item, const Rect2 &rect, float ratio, const Look &look, const Color &color, const Hole *hole) {
	if (rect.size.x <= 0.0f || rect.size.y <= 0.0f || color.a <= 0.0f) {
		return;
	}
	// Texels for each physical pixel.
	const float detail = look.blur > BLUR_TEXELS ? BLUR_TEXELS / look.blur : 1.0f;
	const float scale = ratio * detail;
	const Vector2 size = rect.size * scale;
	Look small = look;
	Key key = {};
	for (size_t i = 0; i < 4; i++) {
		small.border[i] *= detail;
		key[i] = quantized(small.border[i]);
		for (size_t axis = 0; axis < 2; axis++) {
			small.radius[i][axis] *= detail;
			key[4 + 2 * i + axis] = quantized(small.radius[i][axis]);
		}
	}
	small.blur *= detail;
	key[12] = int32_t(small.sides);
	key[13] = quantized(small.blur);

	// The corners and what the blur reaches keep their size. Where they do not fit, the mask is made for one length.
	const float reach = std::ceil(small.blur * BLUR_REACH);
	const auto edge = [&](size_t axis, int a, int b, int side) {
		return std::ceil(std::max({ small.radius[size_t(a)][axis], small.radius[size_t(b)][axis], small.border[size_t(side)] })) + 1.0f + reach;
	};
	std::array<float, 2> exact = {};
	for (size_t axis = 0; axis < 2; axis++) {
		const float stiff = axis == 0 ? edge(0, 0, 3, 3) + edge(0, 1, 2, 1) : edge(1, 0, 1, 0) + edge(1, 2, 3, 2);
		if (size[int(axis)] < stiff + 1.0f) {
			key[axis + 14] = std::max(1, quantized(size[int(axis)]));
			exact[axis] = float(key[axis + 14]) / STEP;
		}
	}
	auto found = masks.find(key);
	if (found == masks.end()) {
		found = masks.emplace(key, make(small, exact)).first;
	}
	const Mask &mask = found->second;

	RenderingServer *rs = RenderingServer::get_singleton();
	const float unit = 1.0f / scale;
	rs->canvas_item_add_set_transform(item, Transform2D(unit, 0.0f, 0.0f, unit, rect.position.x, rect.position.y));
	Rect2 target(-mask.pad, -mask.pad, size.x + 2.0f * mask.pad, size.y + 2.0f * mask.pad);
	for (int axis = 0; axis < 2; axis++) {
		if (exact[size_t(axis)] > 0.0f) {
			target.size[axis] = mask.region.size[axis];
		}
	}
	if (hole) {
		Around around(target, mask.region, mask.begin, mask.end, mask.page, color);
		Hole small_hole = { Rect2((hole->rect.position - rect.position) * scale, hole->rect.size * scale), {} };
		for (size_t i = 0; i < 4; i++) {
			small_hole.radius[i][0] = hole->radius[i][0] * scale;
			small_hole.radius[i][1] = hole->radius[i][1] * scale;
		}
		around.cut(small_hole, detail);
		rs->canvas_item_add_triangle_array(item, around.indices, around.points, around.colors, around.uvs, PackedInt32Array(), PackedFloat32Array(), mask.texture);
	} else {
		rs->canvas_item_add_nine_patch(item, target, mask.region, mask.texture, mask.begin, mask.end, RenderingServer::NINE_PATCH_STRETCH, RenderingServer::NINE_PATCH_STRETCH, true, color);
	}
	rs->canvas_item_add_set_transform(item, Transform2D());
}

void Shapes::draw_vector(RID item, const Rect2 &rect, const String &markup, const Color *tone) {
	RenderingServer *rs = RenderingServer::get_singleton();
	Mask *mask = drawings.getptr(markup);
	if (!mask) {
		Mask fresh;
		const Ref<Image> image = rasterized(markup);
		if (image.is_valid()) {
			const int width = image->get_width(), height = image->get_height();
			if (tone) {
				const PackedByteArray data = image->get_data();
				std::vector<float> alpha(size_t(width) * size_t(height));
				for (size_t i = 0; i < alpha.size(); i++) {
					alpha[i] = float(data[int64_t(i) * 4 + 3]) / 255.0f;
				}
				store(fresh, alpha, width, height);
			} else {
				fresh.texture = rs->texture_2d_create(image);
				fresh.region = Rect2(0.0f, 0.0f, float(width), float(height));
				textures.push_back(fresh.texture);
			}
		}
		// A document that Godot cannot read stays empty and is not tried again.
		mask = &drawings.insert(markup, fresh)->value;
	}
	if (mask->texture.is_valid()) {
		rs->canvas_item_add_texture_rect_region(item, rect, mask->texture, mask->region, tone ? *tone : Color(1.0f, 1.0f, 1.0f), false, true);
	}
}

void Shapes::draw_moving(RID item, const Rect2 &rect, const String &markup, const Color *tone, std::pair<RID, Vector2i> &slot) {
	RenderingServer *rs = RenderingServer::get_singleton();
	Ref<Image> *known = moments.getptr(markup);
	if (!known) {
		Ref<Image> image = rasterized(markup);
		if (image.is_valid() && tone) {
			PackedByteArray data = image->get_data();
			uint8_t *bytes = data.ptrw();
			for (int64_t i = 0; i < data.size(); i += 4) {
				bytes[i] = bytes[i + 1] = bytes[i + 2] = 255;
			}
			image->set_data(image->get_width(), image->get_height(), false, Image::FORMAT_RGBA8, data);
		}
		known = &moments.insert(markup, image)->value;
	}
	if (known->is_null()) {
		return;
	}
	const Ref<Image> image = *known;
	if (slot.first.is_valid() && slot.second == image->get_size()) {
		rs->texture_2d_update(slot.first, image, 0);
	} else {
		if (slot.first.is_valid()) {
			rs->free_rid(slot.first);
		}
		slot = { rs->texture_2d_create(image), image->get_size() };
	}
	rs->canvas_item_add_texture_rect(item, rect, slot.first, false, tone ? *tone : Color(1.0f, 1.0f, 1.0f));
}

Shapes::Mask Shapes::make(const Look &look, const std::array<float, 2> &exact) {
	const float reach = std::ceil(look.blur * BLUR_REACH);
	const int pad = int(reach) + 1;
	const auto &r = look.radius;
	const auto &b = look.border;
	const auto edge = [&](float first, float second, float side) { return int(std::ceil(std::max({ first, second, side })) + 1.0f + reach); };
	std::array<int, 2> begin = { edge(r[0][0], r[3][0], b[3]), edge(r[0][1], r[1][1], b[0]) };
	std::array<int, 2> end = { edge(r[1][0], r[2][0], b[1]), edge(r[2][1], r[3][1], b[2]) };
	std::array<float, 2> length;
	std::array<int, 2> texels;
	for (size_t axis = 0; axis < 2; axis++) {
		length[axis] = exact[axis] > 0.0f ? exact[axis] : float(begin[axis] + 1 + end[axis]);
		texels[axis] = int(std::ceil(length[axis])) + 2 * pad;
		if (exact[axis] > 0.0f) {
			begin[axis] = texels[axis] - pad;
			end[axis] = 0;
		}
	}

	Rounded outer = { 0.0f, 0.0f, length[0], length[1], {} };
	Rounded inner = { b[3], b[0], length[0] - b[1], length[1] - b[2], {} };
	for (size_t i = 0; i < 4; i++) {
		const float side_x = i == 1 || i == 2 ? b[1] : b[3];
		const float side_y = i >= 2 ? b[2] : b[0];
		outer.radius[i] = r[i];
		inner.radius[i] = { std::max(0.0f, r[i][0] - side_x), std::max(0.0f, r[i][1] - side_y) };
	}
	const bool ring = b[0] + b[1] + b[2] + b[3] > 0.0f;
	// The sides meet on the line from the outer to the inner corner.
	const auto side_at = [&](float x, float y) {
		const std::array<float, 4> depth = { y / std::max(b[0], 0.001f), (length[0] - x) / std::max(b[1], 0.001f), (length[1] - y) / std::max(b[2], 0.001f), x / std::max(b[3], 0.001f) };
		return 1u << (std::min_element(depth.begin(), depth.end()) - depth.begin());
	};
	const int width = texels[0], height = texels[1];
	std::vector<float> alpha(size_t(width * height));
	for (int row = 0; row < height; row++) {
		for (int column = 0; column < width; column++) {
			const float x = float(column - pad) + 0.5f, y = float(row - pad) + 0.5f;
			float value = outer.coverage(x, y);
			if (ring) {
				value = std::max(0.0f, value - inner.coverage(x, y));
				if (look.sides != 15 && !(look.sides & side_at(x, y))) {
					value = 0.0f;
				}
			}
			alpha[size_t(row * width + column)] = value;
		}
	}
	if (look.blur > 0.0f) {
		blur(alpha, width, height, look.blur);
	}

	Mask mask;
	mask.pad = float(pad);
	mask.begin = Vector2(float(begin[0] + pad), float(begin[1] + pad));
	mask.end = Vector2(exact[0] > 0.0f ? 0.0f : float(end[0] + pad), exact[1] > 0.0f ? 0.0f : float(end[1] + pad));
	store(mask, alpha, width, height);
	return mask;
}

/// Puts a mask into the first page with room, one texel away from its neighbours.
void Shapes::store(Mask &mask, const std::vector<float> &alpha, int width, int height) {
	Page *page = nullptr;
	for (Page &candidate : pages) {
		if (candidate.x + width > candidate.size) {
			if (candidate.y + candidate.shelf + height > candidate.size || width > candidate.size) {
				continue;
			}
			candidate.x = 0;
			candidate.y += candidate.shelf;
			candidate.shelf = 0;
		}
		if (candidate.y + height <= candidate.size) {
			page = &candidate;
			break;
		}
	}
	if (!page) {
		Page fresh;
		fresh.size = std::max({ PAGE_TEXELS, width, height });
		fresh.data.resize(int64_t(fresh.size) * fresh.size * 2);
		// White, transparent: one byte of light and one of alpha.
		const uint8_t blank[2] = { 255, 0 };
		uint16_t texel;
		std::memcpy(&texel, blank, 2);
		uint16_t *texels = reinterpret_cast<uint16_t *>(fresh.data.ptrw());
		std::fill(texels, texels + int64_t(fresh.size) * fresh.size, texel);
		fresh.texture = RenderingServer::get_singleton()->texture_2d_create(Image::create_from_data(fresh.size, fresh.size, false, Image::FORMAT_LA8, fresh.data));
		pages.push_back(fresh);
		page = &pages.back();
	}
	uint8_t *bytes = page->data.ptrw();
	for (int row = 0; row < height; row++) {
		for (int column = 0; column < width; column++) {
			const int64_t at = (int64_t(page->y + row) * page->size + page->x + column) * 2 + 1;
			bytes[at] = uint8_t(std::lround(std::clamp(alpha[size_t(row * width + column)], 0.0f, 1.0f) * 255.0f));
		}
	}
	mask.texture = page->texture;
	mask.page = float(page->size);
	mask.region = Rect2(float(page->x), float(page->y), float(width), float(height));
	page->x += width + 1;
	page->shelf = std::max(page->shelf, height + 1);
	page->changed = true;
}

void Shapes::flush() {
	moments.clear();
	for (Page &page : pages) {
		if (page.changed) {
			page.changed = false;
			RenderingServer::get_singleton()->texture_2d_update(page.texture, Image::create_from_data(page.size, page.size, false, Image::FORMAT_LA8, page.data), 0);
		}
	}
}

} // namespace godot
