// Keeps the last picture on the screen while Godot draws nothing.
#pragma once

namespace vgi {

/**
 * With `low_processor_mode` Godot leaves out the drawing of a frame without a change, but
 * its OpenGL layer still hands a buffer to the screen in every frame, and iOS does not keep
 * the content of that buffer. From now on the layer shows only what Godot drew. Its Metal
 * layer does so by itself. Main thread, before the first picture.
 */
void keep_last_picture();

} // namespace vgi
