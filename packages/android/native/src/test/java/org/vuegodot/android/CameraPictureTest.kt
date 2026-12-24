package org.vuegodot.android

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Test

class CameraPictureTest {
    @Test
    fun rotationFollowsTheScreenOnBothSides() {
        // Usual phones: the back sensor is at 90, the front one at 270.
        assertEquals(listOf(90, 0, 270, 180), listOf(0, 90, 180, 270).map { CameraPicture.rotation(90, it, false) })
        assertEquals(listOf(270, 0, 90, 180), listOf(0, 90, 180, 270).map { CameraPicture.rotation(270, it, true) })
    }

    @Test
    fun theSmallestSizeThatCoversTheWish() {
        fun choose(vararg sizes: Pair<Int, Int>, width: Int = 640, height: Int = 360) = CameraPicture.chooseSize(sizes.toList(), width, height) { it }
        assertEquals(640 to 480, choose(1920 to 1080, 640 to 480, 1280 to 720, 320 to 240))
        assertEquals(640 to 360, choose(640 to 480, 640 to 360))
        assertEquals(640 to 360, choose(640 to 480, 640 to 360, width = 360, height = 640))
        assertEquals(352 to 288, choose(320 to 240, 352 to 288))
        assertEquals(null, choose())
    }

    /** 4 x 2 pixels with a row of 6 bytes; the left half is red, the right half blue. */
    private fun turned(rotation: Int): CameraPicture {
        val light = byteArrayOf(76, 76, 29, 29, 0, 0, 150.toByte(), 76, 29, 29)
        val yuv = YuvPicture(4, 2, light, 6, byteArrayOf(85, 0, -1), byteArrayOf(-1, 0, 107), 6, 2)
        return CameraPicture(if (rotation % 180 == 0) 4 else 2, if (rotation % 180 == 0) 2 else 4).also { yuv.into(it, rotation) }
    }

    /** r, b or, for the brighter pixel in the lower left corner, R. */
    private fun CameraPicture.letters() = (0 until height).map { y ->
        (0 until width).joinToString("") { x ->
            val (r, g, b) = (0..2).map { rgba[(y * width + x) * 4 + it].toInt() and 255 }
            assertEquals(-1, rgba[(y * width + x) * 4 + 3].toInt())
            if (r > 250 && b < 100) (if (g > 50) "R" else "r") else if (b > 250 && r < 5) "b" else "?"
        }
    }

    @Test
    fun coloursAndTurns() {
        assertEquals(listOf("rrbb", "Rrbb"), turned(0).letters())
        assertEquals(listOf("Rr", "rr", "bb", "bb"), turned(90).letters())
        assertEquals(listOf("bbrR", "bbrr"), turned(180).letters())
        assertEquals(listOf("bb", "bb", "rr", "rR"), turned(270).letters())
    }

    @Test
    fun aJpegFitsIntoTheTurnedLimit() {
        assertEquals(360 to 480, CameraPicture(480, 640).fit(640, 360))
        assertEquals(480 to 360, CameraPicture(640, 480).fit(640, 360))
        assertEquals(360 to 640, CameraPicture(720, 1280).fit(640, 360))
        assertEquals(320 to 240, CameraPicture(320, 240).fit(640, 360))
        assertEquals(480 to 640, CameraPicture(480, 640).fit(Int.MAX_VALUE, Int.MAX_VALUE))
    }

    @Test
    fun greyAverages() {
        val picture = CameraPicture(8, 4)
        for (at in picture.rgba.indices) picture.rgba[at] = if (at / 4 % 8 < 4) 0 else -1
        assertArrayEquals(byteArrayOf(0, -1, 0, -1), picture.grey(2, 2))
        assertArrayEquals(byteArrayOf(127), picture.grey(1, 1))
        // More cells than pixels.
        assertEquals(16 * 8, picture.grey(16, 8).size)
        assertEquals(0, picture.grey(0, 8).size)
    }
}
