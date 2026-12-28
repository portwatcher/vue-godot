// Keeps the last picture on the screen while Godot draws nothing.
#pragma once

namespace vgi {

/**
 * With `low_processor_mode` Godot leaves out the drawing of a frame without a change, but
 * its OpenGL layer still goes to the screen in every frame, and iOS says that the content
 * of its buffer is then undefined. This makes the layer keep the content. Nothing to do
 * with Metal, which shows only what was drawn. Main thread, before the first picture.
 */
void keep_last_picture();

} // namespace vgi
