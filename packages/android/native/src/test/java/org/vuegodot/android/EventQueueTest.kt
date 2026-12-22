package org.vuegodot.android

import java.util.concurrent.atomic.AtomicInteger
import kotlin.concurrent.thread
import org.junit.Assert.assertEquals
import org.junit.Test

class EventQueueTest {
    private var wakes = AtomicInteger()
    private fun queue(capacity: Int = 3) = EventQueue(capacity) { wakes.incrementAndGet() }
    private fun EventQueue.Batch.urls() = events.map { it["url"] }

    @Test
    fun `keeps events in order until they are taken`() {
        val queue = queue()
        queue.add("link", mapOf("url" to "a"))
        queue.add("back")
        val batch = queue.take()
        assertEquals(listOf("link", "back"), batch.events.map { it["type"] })
        assertEquals("a", batch.events[0]["url"])
        assertEquals(0, queue.take().events.size)
    }

    @Test
    fun `wakes the reader once per batch`() {
        val queue = queue()
        queue.take()
        repeat(3) { queue.add("back") }
        assertEquals(1, wakes.get())
        queue.take()
        queue.add("back")
        assertEquals(2, wakes.get())
    }

    @Test
    fun `does not wake a reader that has not started`() {
        val queue = queue()
        queue.add("link", mapOf("url" to "a"))
        assertEquals(0, wakes.get())
        assertEquals(listOf("a"), queue.take().urls())
        queue.add("back")
        assertEquals(1, wakes.get())
    }

    @Test
    fun `drops and counts the oldest event when full`() {
        val queue = queue(capacity = 3)
        for (url in listOf("1", "2", "3", "4", "5")) queue.add("link", mapOf("url" to url))
        val batch = queue.take()
        assertEquals(listOf("3", "4", "5"), batch.urls())
        assertEquals(2, batch.dropped)
        assertEquals(0, queue.take().dropped)
    }

    @Test
    fun `never drops a reply`() {
        val queue = queue(capacity = 2)
        queue.addReply("secure-storage", mapOf("url" to "reply"))
        repeat(10) { queue.add("link", mapOf("url" to "$it")) }
        val batch = queue.take()
        assertEquals(listOf("reply", "8", "9"), batch.urls())
        assertEquals(8, batch.dropped)
    }

    @Test
    fun `keeps only the latest state event`() {
        val queue = queue(capacity = 2)
        queue.add("link", mapOf("url" to "a"))
        repeat(100) { queue.add("insets", mapOf("url" to "$it"), latestOnly = true) }
        val batch = queue.take()
        assertEquals(listOf("a", "99"), batch.urls())
        assertEquals(0, batch.dropped)
    }

    @Test
    fun `loses nothing between threads`() {
        val queue = queue(capacity = 1)
        val writers = List(4) { thread { repeat(500) { queue.addReply("r", emptyMap()) } } }
        var taken = 0
        while (writers.any { it.isAlive }) taken += queue.take().events.size
        taken += queue.take().events.size
        assertEquals(2000, taken)
    }
}
