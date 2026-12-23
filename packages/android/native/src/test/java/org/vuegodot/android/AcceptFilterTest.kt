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
        assertEquals(listOf("image/*", "application/pdf"), filter("image/*,application/pdf").mimeTypes)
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
    fun jpegExtensionsThatAndroidDoesNotKnowArePictures() {
        val filter = filter("image/png,.png,image/jpeg,.jfif")
        assertTrue(filter.isVisualMedia)
        assertEquals(listOf("image/png", "image/jpeg"), filter.mimeTypes)
        assertTrue(filter(".jfif").matches("photo", "image/jpeg"))
        assertTrue(filter(".jfif").matches("photo.jfif", "application/octet-stream"))
    }

    @Test
    fun aFileWithAnotherTypeCanBePickedByItsExtension() {
        val vrm = AcceptFilter(".vrm") { "x-world/x-vrml" }
        assertEquals(listOf("*/*"), vrm.mimeTypes)
        assertTrue(vrm.matches("a.vrm", "application/octet-stream"))
        assertFalse(vrm.matches("a.xml", "text/xml"))
        assertEquals(listOf("application/pdf", "application/octet-stream"), filter(".pdf").mimeTypes)
        assertFalse(filter(".pdf").matches("a.zip", "application/octet-stream"))
    }

    @Test
    fun aFileOfTheTypeNeedsNoExtension() {
        assertTrue(filter(".pdf").matches("Report", "application/pdf"))
        assertFalse(filter(".pdf").matches("Report", "text/plain"))
        assertFalse(filter(".vrm").matches("Report", ""))
        val bin = AcceptFilter(".bin") { "application/octet-stream" }
        assertFalse(bin.matches("a.zip", "application/octet-stream"))
    }

    @Test
    fun namesOfOtherAppsCannotLeaveTheFolder() {
        assertEquals("passwd", AcceptFilter.safeFileName("../../etc/passwd"))
        assertEquals("b.txt", AcceptFilter.safeFileName("a\\b.txt"))
        assertEquals("file", AcceptFilter.safeFileName("../.."))
        assertEquals("图 1.png", AcceptFilter.safeFileName("图 1\n.png"))
        val long = AcceptFilter.safeFileName("x".repeat(300) + ".png")
        assertEquals(200, long.length)
        assertTrue(long.endsWith(".png"))
        val chinese = AcceptFilter.safeFileName("图".repeat(100) + ".png")
        assertEquals("图".repeat(65) + ".png", chinese)
        val emoji = AcceptFilter.safeFileName("a" + "😀".repeat(100))
        assertEquals("a" + "😀".repeat(49), emoji)
    }

    @Test
    fun aTypeThatIsNotRegisteredIsEmpty() {
        assertEquals("", AcceptFilter.webType("x-world/x-vrml"))
        assertEquals("", AcceptFilter.webType(""))
        assertEquals("model/gltf-binary", AcceptFilter.webType("model/gltf-binary"))
        assertEquals("application/octet-stream", AcceptFilter.webType("application/octet-stream"))
    }

    @Test
    fun aSavedFileHasTheTypeOfItsExtension() {
        val types = mapOf("vrm" to "x-world/x-vrml", "txt" to "text/plain")
        fun type(name: String, given: String) = AcceptFilter.typeToSave(name, given, types::get)
        assertEquals("x-world/x-vrml", type("a.VRM", "application/octet-stream"))
        assertEquals("application/octet-stream", type("a.unknown", "model/gltf-binary"))
        assertEquals("text/plain", type("a.txt", ""))
        assertEquals("text/plain", type("notes", "text/plain"))
        assertEquals("application/octet-stream", type("notes", ""))
    }

    @Test
    fun severalFilesShareOneType() {
        assertEquals("image/png", AcceptFilter.commonType(listOf("image/png", "image/png")))
        assertEquals("image/*", AcceptFilter.commonType(listOf("image/png", "image/jpeg")))
        assertEquals("*/*", AcceptFilter.commonType(listOf("image/png", "text/plain")))
    }
}
