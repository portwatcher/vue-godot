#pragma once

#include "core.h"

#include <godot_cpp/classes/image.hpp>
#include <godot_cpp/classes/texture2d.hpp>
#include <godot_cpp/variant/rect2.hpp>
#include <godot_cpp/variant/rid.hpp>

#include <map>
#include <memory>
#include <vector>

namespace godot {

/// Pictures with `filter: blur()`.
///
/// Each one is blurred once on the CPU, together with the background and the border of its element, into a small texture.
/// Drawing it costs as much as any picture, and it can be inside a round clip, which a blur on the GPU cannot in Godot.
/// Until its texture is ready nothing shows, so nobody sees the sharp picture.
class Blurs {
public:
	/// A blurred picture that somebody shows. Lengths in the coordinates of the item.
	struct Blurred {
		RID texture;
		Rect2 rect;
		size_t bytes = 0;

		Blurred() = default;
		Blurred(const Blurred &) = delete;
		Blurred &operator=(const Blurred &) = delete;
		~Blurred();
	};
	struct Look {
		/// Standard deviation.
		float blur = 0.0f;
		/// Physical pixels for each unit.
		float ratio = 1.0f;
		VgcssBox box = {};
		/// Where the picture is, which part of it shows (0 to 1), and the corners that cut it.
		Rect2 rect;
		Rect2 part;
		float radius[4][2] = {};
	};

	/// The blurred look of a picture. The texture is transparent until `work` made it.
	std::shared_ptr<Blurred> get(const Ref<Texture2D> &picture, const Look &look);
	/// Makes waiting pictures, at least one, until some milliseconds passed. Returns whether it made one.
	bool work();

private:
	struct Entry {
		std::shared_ptr<Blurred> blurred;
		uint64_t used = 0;
	};
	struct Job {
		std::weak_ptr<Blurred> blurred;
		Ref<Texture2D> picture;
		Look look;
	};
	using Key = std::pair<uint64_t, std::vector<float>>;

	std::map<Key, Entry> known;
	std::vector<Job> jobs;
	uint64_t clock = 0;

	void trim();
};

} // namespace godot
