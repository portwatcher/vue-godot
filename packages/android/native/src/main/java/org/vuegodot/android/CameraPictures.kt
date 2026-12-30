package org.vuegodot.android

/**
 * The pictures of a camera between its thread and Godot's.
 *
 * There are two in turn: Godot copies one while the camera's thread fills the
 * other. After [end] nothing holds a picture, which has some megabytes.
 */
internal class CameraPictures {
    private val turns = arrayOfNulls<CameraPicture>(2)
    private var next = 0
    private var ended = false
    private var waiting: CameraPicture? = null
    private var taken: CameraPicture? = null

    /** The last one that was made. */
    @get:Synchronized
    var newest: CameraPicture? = null
        private set

    /** The one to fill, or null while Godot has not taken the last one. */
    @Synchronized
    fun free(width: Int, height: Int): CameraPicture? {
        if (ended || waiting != null) return null
        val picture = turns[next]?.takeIf { it.width == width && it.height == height } ?: CameraPicture(width, height).also { turns[next] = it }
        next = 1 - next
        return picture
    }

    @Synchronized
    fun offer(picture: CameraPicture) {
        if (ended) return
        newest = picture
        waiting = picture
    }

    /** For Godot's thread, and each picture only once. */
    @Synchronized
    fun take(): CameraPicture? {
        val picture = waiting ?: return null
        taken = picture
        waiting = null
        return picture
    }

    /** The one that Godot took, which the camera's thread does not write before the next [take]. */
    @Synchronized
    fun shown(): CameraPicture? = taken

    @Synchronized
    fun end() {
        ended = true
        turns.fill(null)
        newest = null
        waiting = null
        taken = null
    }
}
