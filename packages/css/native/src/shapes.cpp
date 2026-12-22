#include "shapes.h"

#include <algorithm>
#include <cmath>
#include <cstring>

namespace godot {

namespace {

constexpr int PAGE_TEXELS = 512;
constexpr size_t PAGE_LIMIT = 16;
constexpr size_t TEXTURE_LIMIT = 256;
constexpr float STEP = 8.0f;
/// A blurred mask has little detail, so it is made small: this is its blur in texels.
constexpr float BLUR_TEXELS = 4.0f;
/// A Gaussian ends here for the eye.
constexpr float BLUR_REACH = 3.0f;

int32_t quantized(float value) {
	return int32_t(std::lround(value * STEP));
}

/// An axis-aligned rectangle with elliptic corners.
struct Rounded {
	float left, top, right, bottom;
	/// x and y radius of each corner.
	std::array<std::array<float, 2>, 4> radius;

	/// Which part of the pixel with this centre is inside.
	float coverage(float x, float y) const {
		if (right <= left || bottom <= top) {
			return 0.0f;
		}
		// Straight edges cover exactly the part of the pixel that they cut off.
		const auto covered = [](float at, float from, float to) { return std::clamp(std::min(at + 0.5f, to) - std::max(at - 0.5f, from), 0.0f, 1.0f); };
		const float box = covered(x, left, right) * covered(y, top, bottom);
		for (int i = 0; i < 4; i++) {
			const float rx = radius[i][0], ry = radius[i][1];
			if (rx <= 0.0f || ry <= 0.0f) {
				continue;
			}
			const bool at_right = i == 1 || i == 2;
			const bool at_bottom = i >= 2;
			const float dx = at_right ? x - (right - rx) : (left + rx) - x;
			const float dy = at_bottom ? y - (bottom - ry) : (top + ry) - y;
			if (dx <= 0.0f || dy <= 0.0f) {
				continue;
			}
			// Distance to the ellipse, exact for a circle.
			const float length = std::hypot(dx / rx, dy / ry);
			const float slope = std::hypot(dx / (rx * rx), dy / (ry * ry)) / length;
			return std::min(box, std::clamp(0.5f - (length - 1.0f) / slope, 0.0f, 1.0f));
		}
		return box;
	}
};

void blur_line(const float *from, float *to, int count, int stride, const std::vector<float> &kernel) {
	const int reach = int(kernel.size()) - 1;
	for (int i = 0; i < count; i++) {
		float sum = from[i * stride] * kernel[0];
		for (int k = 1; k <= reach; k++) {
			sum += kernel[size_t(k)] * ((i >= k ? from[(i - k) * stride] : 0.0f) + (i + k < count ? from[(i + k) * stride] : 0.0f));
		}
		to[i * stride] = sum;
	}
}

void blur(std::vector<float> &alpha, int width, int height, float sigma) {
	std::vector<float> kernel(size_t(std::ceil(sigma * BLUR_REACH)) + 1);
	float sum = 0.0f;
	for (size_t i = 0; i < kernel.size(); i++) {
		kernel[i] = std::exp(-float(i * i) / (2.0f * sigma * sigma));
		sum += i == 0 ? kernel[i] : 2.0f * kernel[i];
	}
	for (float &weight : kernel) {
		weight /= sum;
	}
	std::vector<float> between(alpha.size());
	for (int y = 0; y < height; y++) {
		blur_line(&alpha[size_t(y * width)], &between[size_t(y * width)], width, 1, kernel);
	}
	for (int x = 0; x < width; x++) {
		blur_line(&between[size_t(x)], &alpha[size_t(x)], height, width, kernel);
	}
}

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

void Shapes::draw(RID item, const Rect2 &rect, float ratio, const Look &look, const Color &color) {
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
	rs->canvas_item_add_nine_patch(item, target, mask.region, mask.texture, mask.begin, mask.end, RenderingServer::NINE_PATCH_STRETCH, RenderingServer::NINE_PATCH_STRETCH, true, color);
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
