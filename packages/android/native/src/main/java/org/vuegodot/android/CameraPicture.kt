package org.vuegodot.android

import kotlin.math.roundToInt

/** An upright picture, 4 bytes for a pixel. */
internal class CameraPicture(val width: Int, val height: Int) {
    val rgba = ByteArray(width * height * 4)

    /** Averages in rows from the top. It looks at one pixel of 4 x 4, or at more when the cells are small. */
    fun grey(columns: Int, rows: Int): ByteArray {
        if (columns < 1 || rows < 1) return ByteArray(0)
        val stepX = (width / columns / 4).coerceIn(1, 4)
        val stepY = (height / rows / 4).coerceIn(1, 4)
        return ByteArray(columns * rows) { cell ->
            val column = cell % columns
            val row = cell / columns
            val left = column * width / columns
            val top = row * height / rows
            var sum = 0L
            var count = 0
            for (y in top until maxOf(top + 1, (row + 1) * height / rows) step stepY) {
                for (x in left until maxOf(left + 1, (column + 1) * width / columns) step stepX) {
                    val at = (y * width + x) * 4
                    sum += 77 * (rgba[at].toInt() and 255) + 150 * (rgba[at + 1].toInt() and 255) + 29 * (rgba[at + 2].toInt() and 255)
                    count++
                }
            }
            (sum / count shr 8).toInt().toByte()
        }
    }

    /** The size that fits into [long] x [short], in the direction of the picture and not larger than it. */
    fun fit(long: Int, short: Int): Pair<Int, Int> {
        val scale = minOf(1.0, long.toDouble() / maxOf(width, height), short.toDouble() / minOf(width, height))
        return maxOf(1, (width * scale).roundToInt()) to maxOf(1, (height * scale).roundToInt())
    }

    companion object {
        /**
         * Degrees clockwise from the sensor's picture to an upright one. [display]
         * is the rotation of the screen. The front camera looks the other way, so
         * a turn of the screen counts the other way too.
         */
        fun rotation(sensor: Int, display: Int, front: Boolean): Int = (if (front) sensor + display else sensor - display + 360) % 360

        /** The smallest size that covers the wish in either direction, else the largest. */
        fun <T> chooseSize(sizes: List<T>, width: Int, height: Int, sides: (T) -> Pair<Int, Int>): T? {
            fun area(size: T) = sides(size).let { (a, b) -> a.toLong() * b }
            return sizes.filter { size ->
                val (a, b) = sides(size)
                maxOf(a, b) >= maxOf(width, height) && minOf(a, b) >= minOf(width, height)
            }.minByOrNull(::area) ?: sizes.maxByOrNull(::area)
        }
    }
}

/**
 * The bytes of a YUV_420_888 picture: full-range BT.601, one u and one v for
 * 2 x 2 pixels. [chromaStep] is the distance of two u in a row.
 */
internal class YuvPicture(
    private val width: Int,
    private val height: Int,
    private val y: ByteArray,
    private val yRow: Int,
    private val u: ByteArray,
    private val v: ByteArray,
    private val chromaRow: Int,
    private val chromaStep: Int,
) {
    /** Turn it clockwise by [rotation] into [target], which has the turned size. */
    fun into(target: CameraPicture, rotation: Int) {
        val out = target.rgba
        // Where the pixel (0, 0) goes, and the way to the next one in a row and in a column.
        val (first, right, down) = when (rotation) {
            90 -> Triple(height - 1, height, -1)
            180 -> Triple(width * height - 1, -1, -width)
            270 -> Triple((width - 1) * height, -height, 1)
            else -> Triple(0, 1, width)
        }
        for (row in 0 until height) {
            var at = (first + row * down) * 4
            val step = right * 4
            val yStart = row * yRow
            val chromaStart = (row shr 1) * chromaRow
            var column = 0
            while (column < width) {
                val chroma = chromaStart + (column shr 1) * chromaStep
                val blue = (u[chroma].toInt() and 255) - 128
                val red = (v[chroma].toInt() and 255) - 128
                // 16-bit fractions of 1.402, 0.344, 0.714 and 1.772.
                val r = 91881 * red + HALF
                val g = -22554 * blue - 46802 * red + HALF
                val b = 116130 * blue + HALF
                val end = minOf(column + 2, width)
                while (column < end) {
                    val light = (y[yStart + column].toInt() and 255) shl 16
                    out[at] = clamp(light + r shr 16)
                    out[at + 1] = clamp(light + g shr 16)
                    out[at + 2] = clamp(light + b shr 16)
                    out[at + 3] = -1
                    at += step
                    column++
                }
            }
        }
    }

    private fun clamp(value: Int): Byte = (if (value < 0) 0 else if (value > 255) 255 else value).toByte()

    private companion object {
        const val HALF = 1 shl 15
    }
}
