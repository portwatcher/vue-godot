#include "slot.h"
#include "css_surface.h"

#include <godot_cpp/classes/rendering_server.hpp>

namespace godot {

void CssSlot::hang() {
	if (item.is_valid() && is_inside_tree()) {
		RenderingServer *rs = RenderingServer::get_singleton();
		rs->canvas_item_set_parent(get_canvas_item(), item);
		rs->canvas_item_set_transform(get_canvas_item(), place);
	}
}

void CssSlot::_notification(int what) {
	if (what == NOTIFICATION_DRAW) {
		hang();
	}
}

void CssSlot::put(const RID &canvas, const Rect2 &rect, const Transform2D &to_viewport) {
	item = canvas;
	place = Transform2D(0.0f, rect.position);
	const Transform2D at = to_viewport * place;
	set_position(at.get_origin());
	set_size(rect.size);
	set_rotation(at.get_rotation());
	set_scale(at.get_scale());
	hang();
}

void CssSlot::leave() {
	item = RID();
	hide();
	hold(nullptr);
	queue_free();
}

Control *CssSlot::held() const {
	return get_child_count() > 0 ? Object::cast_to<Control>(get_child(0)) : nullptr;
}

void CssSlot::hold(Control *control) {
	Control *old = held();
	if (old == control) {
		return;
	}
	if (old != nullptr) {
		remove_child(old);
	}
	if (control != nullptr) {
		if (Node *parent = control->get_parent()) {
			parent->remove_child(control);
		}
		add_child(control);
		control->set_anchors_and_offsets_preset(PRESET_FULL_RECT);
	}
}

bool CssSlot::_has_point(const Vector2 &point) const {
	const CssSurface *surface = Object::cast_to<CssSurface>(get_parent());
	return Rect2(Vector2(), get_size()).has_point(point) && surface != nullptr && surface->hit_test(get_transform().xform(point)) == element;
}

} // namespace godot
