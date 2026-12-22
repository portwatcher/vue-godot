package org.vuegodot.android

import java.io.File
import java.security.UnrecoverableKeyException
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class SecureStoreTest {
    private class FakeKeys : KeySource {
        val keys = linkedMapOf<String, SecretKey?>()
        /** The Keystore cannot read these keys now. */
        val busy = mutableSetOf<String>()
        private var next = 1
        override fun currentId() = keys.keys.lastOrNull()
        override fun create(): String {
            val id = "key-${System.identityHashCode(this)}-${next++}"
            keys[id] = KeyGenerator.getInstance("AES").run { init(256); generateKey() }
            return id
        }
        override fun find(id: String): SecretKey? {
            if (id in busy) throw UnrecoverableKeyException("busy")
            return keys[id]
        }
        override fun delete(id: String) { keys.remove(id) }
    }

    @get:Rule val folder = TemporaryFolder()
    private val keys = FakeKeys()
    private lateinit var directory: File
    private lateinit var store: SecureStore

    @Before
    fun setUp() {
        directory = File(folder.root, "secure")
        store = SecureStore(directory, keys)
    }

    private fun reason(block: () -> Unit) = assertThrows(SecureStoreException::class.java) { block() }.reason

    @Test
    fun `stores, replaces and removes items`() {
        assertNull(store.read("app", "token"))
        store.write("app", "token", "one")
        store.write("app", "token", "zwei ✓")
        store.write("app", "empty", "")
        assertEquals("zwei ✓", store.read("app", "token"))
        assertEquals("", store.read("app", "empty"))
        assertNull(store.read("other", "token"))
        store.remove("app", "token")
        store.remove("app", "token")
        assertNull(store.read("app", "token"))
        assertEquals(1, keys.keys.size)
    }

    @Test
    fun `writes neither the value nor the names`() {
        store.write("app", "session-token", "very-secret")
        val file = directory.listFiles()!!.single()
        val text = file.name + String(file.readBytes(), Charsets.ISO_8859_1)
        assertFalse(text.contains("very-secret"))
        assertFalse(text.contains("session-token"))
        val before = file.readBytes()
        store.write("app", "session-token", "very-secret")
        assertNotEquals(before.toList(), directory.listFiles()!!.single().readBytes().toList())
    }

    @Test
    fun `a lost key is reported, and writing again recovers`() {
        store.write("app", "token", "old")
        store.write("app", "other", "old")
        keys.keys.clear()
        assertEquals("key-lost", reason { store.read("app", "token") })
        store.write("app", "token", "new")
        assertEquals("new", store.read("app", "token"))
        assertEquals("key-lost", reason { store.read("app", "other") })
        store.remove("app", "other")
        assertNull(store.read("app", "other"))
    }

    @Test
    fun `a key that Android invalidated is replaced on the next write`() {
        store.write("app", "token", "old")
        keys.keys[keys.currentId()!!] = null
        assertEquals("key-lost", reason { store.read("app", "token") })
        store.write("app", "token", "new")
        assertEquals("new", store.read("app", "token"))
        assertEquals(1, keys.keys.size)
    }

    @Test
    fun `a key that cannot be read for a moment is kept`() {
        store.write("app", "token", "old")
        val first = keys.currentId()!!
        keys.busy += first
        assertThrows(UnrecoverableKeyException::class.java) { store.read("app", "token") }
        store.write("app", "other", "new")
        assertEquals("new", store.read("app", "other"))
        keys.busy.clear()
        assertEquals("old", store.read("app", "token"))
        assertEquals("new", store.read("app", "other"))
    }

    @Test
    fun `files restored on another phone read as key-lost, also after that phone has a key`() {
        store.write("app", "token", "old")
        val otherPhone = SecureStore(directory, FakeKeys())
        assertEquals("key-lost", reason { otherPhone.read("app", "token") })
        otherPhone.write("app", "fresh", "value")
        assertEquals("key-lost", reason { otherPhone.read("app", "token") })
        assertEquals("value", otherPhone.read("app", "fresh"))
    }

    @Test
    fun `damaged and swapped files fail`() {
        store.write("app", "a", "1")
        store.write("app", "b", "2")
        val a = store.fileOf("app", "a")
        val b = store.fileOf("app", "b")
        a.copyTo(b, overwrite = true)
        assertEquals("failed", reason { store.read("app", "b") })
        val whole = a.readBytes()
        for (size in 0 until whole.size) {
            a.writeBytes(whole.copyOf(size))
            assertEquals("failed", reason { store.read("app", "a") })
        }
        a.writeBytes(whole.apply { this[size - 1] = (this[size - 1] + 1).toByte() })
        assertEquals("failed", reason { store.read("app", "a") })
    }
}
