package org.vuegodot.android

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class AcceptFilterTest {
    private val types = mapOf("png" to "image/png", "pdf" to "application/pdf")
    private fun filter(accept: String) = AcceptFilter(accept, types::get)

    @Test
    fun picturesUseThePhotoPicker() {
        assertTrue(filter("image/*, .png").isVisualMedia)
        assertFalse(filter("image/*,.pdf").isVisualMedia)
        assertFalse(filter("").isVisualMedia)
        assertEquals(listOf("image/*", "application/pdf"), filter("image/*,.pdf").mimeTypes)
    }

    @Test
    fun anUnknownExtensionShowsEveryFileAndIsCheckedAfterwards() {
        val filter = filter(".vrm,image/png")
        assertEquals(listOf("*/*"), filter.mimeTypes)
        assertTrue(filter.matches("Model.VRM", "application/octet-stream"))
        assertTrue(filter.matches("a", "image/png"))
        assertFalse(filter.matches("a.zip", "application/zip"))
        assertTrue(filter("").matches("a.zip", ""))
    }

    @Test
    fun namesOfOtherAppsCannotLeaveTheFolder() {
        assertEquals("passwd", AcceptFilter.safeFileName("../../etc/passwd"))
        assertEquals("b.txt", AcceptFilter.safeFileName("a\\b.txt"))
        assertEquals("file", AcceptFilter.safeFileName("../.."))
        assertEquals("图 1.png", AcceptFilter.safeFileName("图 1\n.png"))
        val long = AcceptFilter.safeFileName("x".repeat(300) + ".png")
        assertEquals(120, long.length)
        assertTrue(long.endsWith(".png"))
    }

    @Test
    fun severalFilesShareOneType() {
        assertEquals("image/png", AcceptFilter.commonType(listOf("image/png", "image/png")))
        assertEquals("image/*", AcceptFilter.commonType(listOf("image/png", "image/jpeg")))
        assertEquals("*/*", AcceptFilter.commonType(listOf("image/png", "text/plain")))
    }
}
