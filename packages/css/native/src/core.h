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
};

struct VgcssSeg {
	uint32_t line;
	uint32_t run;
	float x;
	float width;
	uint32_t handle;
};

struct VgcssBox {
	float x, y, w, h;
	float radius[4];
	VgcssRgba fill;
	float border[4];
	VgcssRgba border_color[4];
	float blur;
	float spread;
};

struct VgcssItemState {
	uint32_t parent;
	int32_t index;
	float matrix[6];
	float opacity;
	uint32_t clip;
	float size[2];
};

struct VgcssHost {
	void *user;
	uint32_t (*font)(void *, const uint8_t *, size_t, uint16_t, bool);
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
};

struct VgcssStats {
	uint32_t styled, shared, boxes_built, measured, painted, nodes;
};

struct VgcssEngine;

VgcssEngine *vgcss_new(const VgcssHost *);
void vgcss_free(VgcssEngine *);
int32_t vgcss_load(VgcssEngine *, const uint8_t *, size_t, bool user_agent);
void vgcss_set_env(VgcssEngine *, float width, float height, bool dark, bool reduced_motion, bool hover);
int32_t vgcss_apply(VgcssEngine *, const uint8_t *, size_t);
void vgcss_restyle(VgcssEngine *);
void vgcss_update(VgcssEngine *);
void vgcss_paint(VgcssEngine *);
bool vgcss_rect(const VgcssEngine *, uint32_t id, float *out);
VgcssStats vgcss_stats(VgcssEngine *);
size_t vgcss_heap_bytes();
}

namespace vgcss {
constexpr uint32_t WRAP_ANYWHERE = 1;
constexpr uint32_t WRAP_COMMIT = 2;
} // namespace vgcss
