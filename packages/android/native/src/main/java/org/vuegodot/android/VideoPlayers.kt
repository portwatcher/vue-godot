package org.vuegodot.android

import android.content.Context
import android.os.Handler
import java.util.concurrent.ConcurrentHashMap
import org.json.JSONObject

/**
 * The videos that are open, by the numbers of JavaScript. Godot's thread calls everything but [pauseAll].
 *
 * This class does not name the player library: an app without videos does not have it.
 */
internal class VideoPlayers(
    private val context: Context,
    private val handler: Handler,
    private val onFrame: () -> Unit,
    private val onEvent: (Map<String, Any>) -> Unit,
) {
    private val players = ConcurrentHashMap<Int, VideoPlayer>()

    fun open(id: Int, options: JSONObject) {
        try {
            players[id] = VideoPlayer(context, handler, options, onFrame) { onEvent(it + ("id" to id)) }
        } catch (error: NoClassDefFoundError) {
            onEvent(mapOf("id" to id, "what" to "failed", "reason" to "unsupported", "error" to "The player is not in this app: $error"))
        }
    }

    operator fun get(id: Int): VideoPlayer? = players[id]

    fun close(id: Int) {
        players.remove(id)?.release()
    }

    /** The app is not on the screen any more. Main thread. */
    fun pauseAll() = players.values.forEach { it.pauseBySystem() }
}
