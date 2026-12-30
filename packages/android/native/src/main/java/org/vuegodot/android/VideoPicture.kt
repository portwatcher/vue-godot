package org.vuegodot.android

/** What the shader of `@vue-godot/device` needs to read a picture of a decoder. */
internal object VideoPicture {
    /**
     * [matrix] is the one of `SurfaceTexture`: it maps places that count from the lower left corner. The answer maps
     * places that count from the upper left one: `x + a * u + b * v`, `y + c * u + d * v`.
     */
    fun place(matrix: FloatArray): Map<String, Double> = mapOf(
        "x" to (matrix[4] + matrix[12]).toDouble(),
        "y" to (matrix[5] + matrix[13]).toDouble(),
        "a" to matrix[0].toDouble(),
        "b" to -matrix[4].toDouble(),
        "c" to matrix[1].toDouble(),
        "d" to -matrix[5].toDouble(),
    )

    /** The error codes of `PlaybackException` come in groups of 1000. */
    fun reasonOf(errorCode: Int): String = when (errorCode) {
        in 2000..2999 -> "network"
        CONTAINER_UNSUPPORTED, MANIFEST_UNSUPPORTED, FORMAT_UNSUPPORTED, FORMAT_TOO_LARGE -> "unsupported"
        else -> "decode"
    }

    const val CONTAINER_UNSUPPORTED = 3003
    private const val MANIFEST_UNSUPPORTED = 3004
    private const val FORMAT_TOO_LARGE = 4004
    private const val FORMAT_UNSUPPORTED = 4005
}
