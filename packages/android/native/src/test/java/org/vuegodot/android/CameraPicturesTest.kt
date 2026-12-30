package org.vuegodot.android

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotSame
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Test

class CameraPicturesTest {
    private val pictures = CameraPictures()

    private fun show(width: Int = 4, height: Int = 2) = pictures.free(width, height)?.also(pictures::offer)

    @Test
    fun `two pictures in turn, and the next one only after Godot took the last`() {
        val first = show()
        assertNull(show())
        assertSame(first, pictures.take())
        assertNull(pictures.take())
        val second = show()
        assertNotSame(first, second)
        assertSame(first, pictures.shown())
        assertSame(second, pictures.newest)
        pictures.take()
        assertSame(first, show())
        pictures.take()
        assertEquals(2 to 4, show(2, 4)?.let { it.width to it.height })
    }

    @Test
    fun `the end lets go of every picture, also of the one that Godot took`() {
        show()
        pictures.take()
        show()
        pictures.end()
        assertNull(pictures.shown())
        assertNull(pictures.newest)
        assertNull(pictures.take())
        assertNull(show())
        // Every field, so that a new one is not forgotten.
        for (field in CameraPictures::class.java.declaredFields) {
            field.isAccessible = true
            val value = field.get(pictures)
            val held = if (value is Array<*>) value.filterNotNull() else listOfNotNull(value as? CameraPicture)
            assertEquals(field.name, emptyList<Any>(), held)
        }
    }
}
