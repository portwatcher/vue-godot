#pragma once

#include <godot_cpp/classes/control.hpp>

namespace godot {

class CssSurface;

/// Holds one Godot control of the application on the content box of its element.
///
/// For input it is a child of the surface, at the place where the box is in the viewport. For drawing it hangs
/// below the canvas item of the element, so that it scrolls, clips and fades like the element. Godot writes its own
/// parent and transform when it draws a control again, so both are set again after that.
class CssSlot : public Control {
	GDCLASS(CssSlot, Control)

	RID item;
	Transform2D place;

	void hang();

protected:
	static void _bind_methods() {}
	void _notification(int what);

public:
	uint32_t element = 0;

	/// `rect` is the content box in `item`, `to_viewport` goes from the item to the viewport.
	void put(const RID &item, const Rect2 &rect, const Transform2D &to_viewport);
	/// Gives the control back and lets go of the canvas item, which the surface frees with the element.
	void leave();
	Control *held() const;
	void hold(Control *control);
	/// Only where the element is on top: a dialog above it and the edge of a scroll box take the press away.
	bool _has_point(const Vector2 &point) const override;
};

} // namespace godot
