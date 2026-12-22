package org.vuegodot.android

import kotlin.math.abs
import kotlin.math.sqrt

/** One block of 16-bit little-endian mono samples; levels are 0 to 1. */
class AudioBlock(val pcm: ByteArray, val rms: Double, val peak: Double, val droppedBefore: Int = 0)

/** Blocks waiting for JavaScript; when it does not read in time the oldest go and are counted. */
class AudioBlocks(private val capacity: Int) {
    private val blocks = ArrayDeque<AudioBlock>()
    private var pendingDrops = 0

    @Synchronized
    fun put(pcm: ByteArray) {
        if (blocks.size >= capacity) {
            blocks.removeFirst()
            pendingDrops++
        }
        val (rms, peak) = level(pcm)
        blocks.addLast(AudioBlock(pcm, rms, peak))
    }

    /** Every block, oldest first. The first one says how many were lost before it. */
    @Synchronized
    fun take(): List<AudioBlock> {
        val taken = blocks.toList()
        blocks.clear()
        if (taken.isEmpty() || pendingDrops == 0) return taken
        val first = taken[0]
        val marked = AudioBlock(first.pcm, first.rms, first.peak, pendingDrops)
        pendingDrops = 0
        return listOf(marked) + taken.drop(1)
    }

    companion object {
        fun level(pcm: ByteArray): Pair<Double, Double> {
            val count = pcm.size / 2
            if (count == 0) return 0.0 to 0.0
            var squares = 0.0
            var peak = 0
            for (index in 0 until count) {
                val sample = (pcm[index * 2].toInt() and 0xff) or (pcm[index * 2 + 1].toInt() shl 8)
                squares += sample.toDouble() * sample
                peak = maxOf(peak, abs(sample))
            }
            return sqrt(squares / count) / 32768 to peak / 32768.0
        }
    }
}
