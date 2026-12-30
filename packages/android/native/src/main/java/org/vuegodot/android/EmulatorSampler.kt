package org.vuegodot.android

import android.opengl.GLES20
import android.os.Build

/**
 * The Android emulator forgets the texture unit that `glUniform1iv` gives to a `samplerExternalOES`, and Godot sets
 * its samplers with that function. Every video is then black. `glUniform1i` with the same value corrects it.
 */
internal object EmulatorSampler {
    private const val NAME = "m_picture"
    private const val LAST_PROGRAM = 1000

    private val isEmulator = Build.HARDWARE in setOf("ranchu", "goldfish")

    /** Needs the graphics context of Godot, and a program that Godot has drawn with already. */
    fun correct() {
        if (!isEmulator) return
        val value = IntArray(1)
        GLES20.glGetIntegerv(GLES20.GL_CURRENT_PROGRAM, value, 0)
        val current = value[0]
        for (program in 1..LAST_PROGRAM) {
            if (!GLES20.glIsProgram(program)) continue
            val location = GLES20.glGetUniformLocation(program, NAME)
            if (location < 0) continue
            GLES20.glGetUniformiv(program, location, value, 0)
            GLES20.glUseProgram(program)
            GLES20.glUniform1i(location, value[0])
        }
        GLES20.glUseProgram(current)
    }
}
