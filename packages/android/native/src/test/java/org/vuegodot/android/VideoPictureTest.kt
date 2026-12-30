package org.vuegodot.android

import org.junit.Assert.assertEquals
import org.junit.Test

class VideoPictureTest {
    /** A place in the texture, for one that counts from the upper left corner of the picture. */
    private fun Map<String, Double>.at(u: Double, v: Double) =
        listOf(getValue("x") + getValue("a") * u + getValue("b") * v, getValue("y") + getValue("c") * u + getValue("d") * v)

    @Test
    fun `an upright picture with an edge at the bottom`() {
        // As Android gives it: turned over, and only 1080 of 1088 lines.
        val matrix = floatArrayOf(1f, 0f, 0f, 0f, 0f, -0.75f, 0f, 0f, 0f, 0f, 1f, 0f, 0f, 0.75f, 0f, 1f)
        val place = VideoPicture.place(matrix)
        assertEquals(listOf(0.0, 0.0), place.at(0.0, 0.0))
        assertEquals(listOf(1.0, 0.75), place.at(1.0, 1.0))
    }

    @Test
    fun `a picture that lies on its side`() {
        // u' = v, v' = u, both from the lower left corner.
        val matrix = floatArrayOf(0f, 1f, 0f, 0f, 1f, 0f, 0f, 0f, 0f, 0f, 1f, 0f, 0f, 0f, 0f, 1f)
        val place = VideoPicture.place(matrix)
        assertEquals(listOf(1.0, 0.0), place.at(0.0, 0.0))
        assertEquals(listOf(0.0, 1.0), place.at(1.0, 1.0))
    }

    @Test
    fun `errors have three reasons`() {
        assertEquals("network", VideoPicture.reasonOf(2004))
        assertEquals("unsupported", VideoPicture.reasonOf(VideoPicture.CONTAINER_UNSUPPORTED))
        assertEquals("decode", VideoPicture.reasonOf(4003))
    }
}
