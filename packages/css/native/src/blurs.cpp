#include "blurs.h"

#include "raster.h"

#include <godot_cpp/classes/rendering_server.hpp>
#include <godot_cpp/variant/packed_byte_array.hpp>

#include <chrono>

namespace godot {

namespace {

/// Looks that nobody shows are kept up to this size, because a list can show them again.
constexpr size_t SPARE_BYTES = 4 << 20;
constexpr int MOST_TEXELS = 2048;
/// A frame of 60 Hz has 16 ms.
constexpr double WORK_MS = 3.0;

/// Colour multiplied with its alpha, from 0 to 1.
using Tone = std::array<float, 4>;

Tone tone_of(const VgcssRgba &color) {
	return { color.r * color.a, color.g * color.a, color.b * color.a, color.a };
}

Tone over(const Tone &front, const Tone &back) {
	Tone out;
	for (size_t i = 0; i < 4; i++) {
		out[i] = front[i] + back[i] * (1.0f - front[3]);
	}
	return out;
}

Rounded rounded(const Rect2 &rect, const float (*radius)[2]) {
	Rounded out = { rect.position.x, rect.position.y, rect.position.x + rect.size.x, rect.position.y + rect.size.y, {} };
	for (size_t i = 0; i < 4; i++) {
		out.radius[i] = { radius[i][0], radius[i][1] };
	}
	return out;
}

/// The pixels of a picture between which a place is read.
struct Pixels {
	const uint8_t *data = nullptr;
	int width = 0;
	int height = 0;
	/// Bytes of a pixel: 1 and 2 are grey, 2 and 4 have alpha.
	int step = 0;

	Tone at(int x, int y) const {
		const uint8_t *p = data + (size_t(std::clamp(y, 0, height - 1)) * size_t(width) + size_t(std::clamp(x, 0, width - 1))) * size_t(step);
		const float a = step == 4 ? p[3] / 255.0f : (step == 2 ? p[1] / 255.0f : 1.0f);
		const bool grey = step < 3;
		return { p[0] / 255.0f * a, p[grey ? 0 : 1] / 255.0f * a, p[grey ? 0 : 2] / 255.0f * a, a };
	}
	Tone between(float x, float y) const {
		const float left = std::floor(x - 0.5f), top = std::floor(y - 0.5f);
		const float across = x - 0.5f - left, down = y - 0.5f - top;
		const Tone a = at(int(left), int(top)), b = at(int(left) + 1, int(top)), c = at(int(left), int(top) + 1), d = at(int(left) + 1, int(top) + 1);
		Tone out;
		for (size_t i = 0; i < 4; i++) {
			out[i] = (a[i] * (1.0f - across) + b[i] * across) * (1.0f - down) + (c[i] * (1.0f - across) + d[i] * across) * down;
		}
		return out;
	}
};

/// The element without blur, at any place.
struct Scene {
	const Blurs::Look &look;
	Pixels pixels;
	Rounded outer, inner, frame;
	bool boxed = false;

	Scene(const Blurs::Look &p_look, const Pixels &p_pixels) :
			look(p_look), pixels(p_pixels) {
		const VgcssBox &box = look.box;
		const Rect2 rect(box.x, box.y, box.w, box.h);
		const float top = box.border[0], right = box.border[1], bottom = box.border[2], left = box.border[3];
		const float edges[4][2] = { { left, top }, { right, top }, { right, bottom }, { left, bottom } };
		float inside[4][2];
		for (size_t i = 0; i < 4; i++) {
			boxed = boxed || (box.border[i] > 0.0f && box.border_color[i].a > 0.0f);
			for (size_t axis = 0; axis < 2; axis++) {
				inside[i][axis] = MAX(box.radius[i][axis] - edges[i][axis], 0.0f);
			}
		}
		boxed = boxed || box.fill.a > 0.0f;
		outer = rounded(rect, box.radius);
		inner = rounded(Rect2(rect.position + Vector2(left, top), rect.size - Vector2(left + right, top + bottom)), inside);
		frame = rounded(look.rect, look.radius);
	}

	Tone at(const Vector2 &p) const {
		Tone out = {};
		if (boxed) {
			const VgcssBox &box = look.box;
			if (outer.covers(p.x, p.y)) {
				out = tone_of(box.fill);
				if (!inner.covers(p.x, p.y)) {
					// The side whose edge is closest, measured in widths of that side.
					const float far[4] = { p.y - outer.top, outer.right - p.x, outer.bottom - p.y, p.x - outer.left };
					size_t side = 0;
					float least = INFINITY;
					for (size_t i = 0; i < 4; i++) {
						if (box.border[i] > 0.0f && far[i] / box.border[i] < least) {
							least = far[i] / box.border[i];
							side = i;
						}
					}
					out = over(tone_of(box.border_color[side]), out);
				}
			}
		}
		if (pixels.data != nullptr && frame.covers(p.x, p.y)) {
			const Vector2 place = look.part.position + (p - look.rect.position) / look.rect.size * look.part.size;
			out = over(pixels.between(place.x * float(pixels.width), place.y * float(pixels.height)), out);
		}
		return out;
	}
};

/// Nothing when Godot has no pixels of the picture.
Ref<Image> pixels_of(const Ref<Texture2D> &picture) {
	Ref<Image> image = picture->get_image();
	if (image.is_null() || image->is_empty() || (image->is_compressed() && image->decompress() != OK)) {
		return Ref<Image>();
	}
	switch (image->get_format()) {
		case Image::FORMAT_L8:
		case Image::FORMAT_LA8:
		case Image::FORMAT_RGB8:
		case Image::FORMAT_RGBA8:
			break;
		default:
			// The picture of a resource can be shared.
			image = image->duplicate();
			image->convert(Image::FORMAT_RGBA8);
	}
	return image;
}

/// The length of a texel, and how many there are around the box and in all.
struct Grid {
	float texel;
	int pad;
	int width;
	int height;

	explicit Grid(const Blurs::Look &look) {
		const float sigma = look.blur * look.ratio;
		const Vector2 size = Vector2(look.box.w, look.box.h) * look.ratio;
		const float reach = 2.0f * BLUR_REACH * sigma;
		texel = MAX(1.0f, MAX(sigma / BLUR_TEXELS, (MAX(size.x, size.y) + reach) / float(MOST_TEXELS - 4))) / look.ratio;
		pad = int(std::ceil(BLUR_REACH * look.blur / texel)) + 1;
		width = int(std::ceil(look.box.w / texel)) + 2 * pad;
		height = int(std::ceil(look.box.h / texel)) + 2 * pad;
	}
	Rect2 rect(const VgcssBox &box) const {
		return Rect2(box.x - float(pad) * texel, box.y - float(pad) * texel, float(width) * texel, float(height) * texel);
	}
};

Ref<Image> blurred(const Ref<Texture2D> &picture, const Blurs::Look &look) {
	Ref<Image> image;
	Pixels pixels;
	if (look.rect.has_area()) {
		image = pixels_of(picture);
		if (image.is_null()) {
			return image;
		}
		constexpr int BYTES[] = { 1, 2, 0, 0, 3, 4 };
		pixels = { image->ptr(), image->get_width(), image->get_height(), BYTES[image->get_format()] };
	}
	const Scene scene(look, pixels);
	const Grid grid(look);
	const Rect2 rect = grid.rect(look.box);
	// Some places of each texel. The blur evens out what lies between them.
	int taps = 2;
	if (pixels.data != nullptr) {
		const Vector2 dense = look.part.size * Vector2(float(pixels.width), float(pixels.height)) / look.rect.size * grid.texel;
		taps = CLAMP(int(std::ceil(MAX(dense.x, dense.y))), 2, 4);
	}
	const size_t count = size_t(grid.width) * size_t(grid.height);
	std::array<std::vector<float>, 4> planes;
	for (std::vector<float> &plane : planes) {
		plane.assign(count, 0.0f);
	}
	const float share = 1.0f / float(taps * taps);
	for (int y = grid.pad; y < grid.height - grid.pad; y++) {
		for (int x = grid.pad; x < grid.width - grid.pad; x++) {
			Tone sum = {};
			for (int tap = 0; tap < taps * taps; tap++) {
				const Vector2 inside((float(tap % taps) + 0.5f) / float(taps), (float(tap / taps) + 0.5f) / float(taps));
				const Tone tone = scene.at(rect.position + (Vector2(float(x), float(y)) + inside) * grid.texel);
				for (size_t i = 0; i < 4; i++) {
					sum[i] += tone[i] * share;
				}
			}
			for (size_t i = 0; i < 4; i++) {
				planes[i][size_t(y) * size_t(grid.width) + size_t(x)] = sum[i];
			}
		}
	}
	// The square texels and the straight lines between them blur a little too: variances of 1/12 and 1/6.
	const float sigma = look.blur / grid.texel;
	const float rest = std::sqrt(MAX(sigma * sigma - 0.25f, 0.01f));
	for (std::vector<float> &plane : planes) {
		blur(plane, grid.width, grid.height, rest);
	}
	PackedByteArray data;
	data.resize(int64_t(count * 4));
	uint8_t *out = data.ptrw();
	for (size_t i = 0; i < count; i++) {
		const float a = planes[3][i];
		for (size_t channel = 0; channel < 3; channel++) {
			*out++ = uint8_t(std::lround(CLAMP(a > 0.0f ? planes[channel][i] / a : 0.0f, 0.0f, 1.0f) * 255.0f));
		}
		*out++ = uint8_t(std::lround(CLAMP(a, 0.0f, 1.0f) * 255.0f));
	}
	return Image::create_from_data(grid.width, grid.height, false, Image::FORMAT_RGBA8, data);
}

double milliseconds() {
	return std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now().time_since_epoch()).count();
}

} // namespace

Blurs::Blurred::~Blurred() {
	if (texture.is_valid()) {
		RenderingServer::get_singleton()->free_rid(texture);
	}
}

std::shared_ptr<Blurs::Blurred> Blurs::get(const Ref<Texture2D> &picture, const Look &look) {
	std::vector<float> numbers = { look.blur, look.ratio, look.rect.position.x, look.rect.position.y, look.rect.size.x, look.rect.size.y, look.part.position.x,
		look.part.position.y, look.part.size.x, look.part.size.y, look.box.x, look.box.y, look.box.w, look.box.h };
	const auto add_color = [&](const VgcssRgba &color) { numbers.insert(numbers.end(), { color.r, color.g, color.b, color.a }); };
	add_color(look.box.fill);
	for (size_t i = 0; i < 4; i++) {
		numbers.insert(numbers.end(), { look.radius[i][0], look.radius[i][1], look.box.radius[i][0], look.box.radius[i][1], look.box.border[i] });
		add_color(look.box.border_color[i]);
	}
	Entry &entry = known[Key(picture->get_instance_id(), std::move(numbers))];
	entry.used = ++clock;
	if (!entry.blurred) {
		const Grid grid(look);
		entry.blurred = std::make_shared<Blurred>();
		entry.blurred->rect = grid.rect(look.box);
		entry.blurred->bytes = size_t(grid.width) * size_t(grid.height) * 4;
		PackedByteArray clear;
		clear.resize(4);
		clear.fill(0);
		entry.blurred->texture = RenderingServer::get_singleton()->texture_2d_create(Image::create_from_data(1, 1, false, Image::FORMAT_RGBA8, clear));
		jobs.push_back({ entry.blurred, picture, look });
	}
	return entry.blurred;
}

bool Blurs::work() {
	if (jobs.empty()) {
		return false;
	}
	const double start = milliseconds();
	size_t done = 0;
	bool made = false;
	while (done < jobs.size() && (!made || milliseconds() - start < WORK_MS)) {
		const Job &job = jobs[done++];
		const std::shared_ptr<Blurred> target = job.blurred.lock();
		if (!target) {
			continue;
		}
		const Ref<Image> image = blurred(job.picture, job.look);
		if (image.is_valid()) {
			RenderingServer *rs = RenderingServer::get_singleton();
			rs->texture_replace(target->texture, rs->texture_2d_create(image));
		}
		made = true;
	}
	jobs.erase(jobs.begin(), jobs.begin() + std::ptrdiff_t(done));
	trim();
	return made;
}

/// Forgets what was not shown for the longest time.
void Blurs::trim() {
	std::vector<std::pair<uint64_t, std::map<Key, Entry>::iterator>> spare;
	size_t bytes = 0;
	for (auto it = known.begin(); it != known.end(); ++it) {
		if (it->second.blurred.use_count() == 1) {
			spare.emplace_back(it->second.used, it);
			bytes += it->second.blurred->bytes;
		}
	}
	std::sort(spare.begin(), spare.end(), [](const auto &a, const auto &b) { return a.first < b.first; });
	for (const auto &[used, it] : spare) {
		if (bytes <= SPARE_BYTES) {
			break;
		}
		bytes -= it->second.blurred->bytes;
		known.erase(it);
	}
}

} // namespace godot
