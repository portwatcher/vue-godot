package org.vuegodot.android

/**
 * Events waiting for JavaScript.
 *
 * Android delivers events before the app's script runs (a cold start by a
 * link) and while Godot's thread is paused (the app is in the background), so
 * they are kept here and JavaScript takes them when it can. The queue is
 * bounded: when it is full, the oldest event is dropped and counted. Replies
 * to a request of JavaScript are never dropped; there is one per request.
 *
 * [notifyReader] runs once when the queue goes from read to unread. It does not
 * run before the first [take]: a link can come before Godot knows the signals of
 * the plugin, and to emit one then ends the app. The reader takes when it starts.
 */
class EventQueue(
    private val capacity: Int = DEFAULT_CAPACITY,
    private val notifyReader: () -> Unit,
) {
    class Batch(val events: List<Map<String, Any>>, val dropped: Int)

    private class Entry(val type: String, val data: Map<String, Any>, val reply: Boolean)

    private val entries = ArrayDeque<Entry>()
    private var droppable = 0
    private var dropped = 0
    private var notified = true

    /** Add an event. With [latestOnly] it replaces a waiting event of the same type. */
    fun add(type: String, data: Map<String, Any> = emptyMap(), latestOnly: Boolean = false) {
        put(Entry(type, data, reply = false), latestOnly)
    }

    /** Add the answer to a request. */
    fun addReply(type: String, data: Map<String, Any>) = put(Entry(type, data, reply = true), false)

    private fun put(entry: Entry, latestOnly: Boolean) {
        val wake = synchronized(this) {
            if (latestOnly) {
                val waiting = entries.indexOfFirst { !it.reply && it.type == entry.type }
                if (waiting >= 0) {
                    entries.removeAt(waiting)
                    droppable--
                }
            }
            entries.addLast(entry)
            if (!entry.reply) {
                droppable++
                if (droppable > capacity) {
                    entries.removeAt(entries.indexOfFirst { !it.reply })
                    droppable--
                    dropped++
                }
            }
            !notified.also { notified = true }
        }
        if (wake) notifyReader()
    }

    /** Take every waiting event, oldest first. */
    @Synchronized
    fun take(): Batch {
        val batch = Batch(entries.map { it.data + ("type" to it.type) }, dropped)
        entries.clear()
        droppable = 0
        dropped = 0
        notified = false
        return batch
    }

    companion object {
        const val DEFAULT_CAPACITY = 64
    }
}
