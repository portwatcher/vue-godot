package org.vuegodot.android

import org.junit.Assert.assertEquals
import org.junit.Test

class AudioTest {
    private fun pcm(vararg samples: Int) = ByteArray(samples.size * 2) { (samples[it / 2] shr (8 * (it % 2))).toByte() }

    @Test
    fun levelOfSignedSamples() {
        val (rms, peak) = AudioBlocks.level(pcm(16384, -16384, 16384, -16384))
        assertEquals(0.5, rms, 1e-9)
        assertEquals(0.5, peak, 1e-9)
        assertEquals(1.0, AudioBlocks.level(pcm(-32768)).second, 1e-9)
        assertEquals(0.0 to 0.0, AudioBlocks.level(ByteArray(0)))
    }

    @Test
    fun aFullQueueDropsTheOldestAndCounts() {
        val blocks = AudioBlocks(2)
        for (sample in 1..5) blocks.put(pcm(sample))
        val taken = blocks.take()
        assertEquals(listOf(4, 5), taken.map { it.pcm[0].toInt() })
        assertEquals(listOf(3, 0), taken.map { it.droppedBefore })
        blocks.put(pcm(6))
        assertEquals(0, blocks.take().single().droppedBefore)
        assertEquals(emptyList<AudioBlock>(), blocks.take())
    }

    @Test
    fun outputFollowsAndroidsOrder() {
        // AudioDeviceInfo: 1 earpiece, 2 speaker, 3 wired headset, 8 A2DP, 22 USB headset, 26 BLE headset.
        assertEquals("speaker", AudioSession.outputOf(listOf(1, 2)))
        assertEquals("wired", AudioSession.outputOf(listOf(1, 2, 22)))
        assertEquals("bluetooth", AudioSession.outputOf(listOf(1, 2, 3, 8)))
        assertEquals("bluetooth", AudioSession.outputOf(listOf(2, 26)))
        assertEquals("other", AudioSession.outputOf(emptyList()))
    }

    @Test
    fun microphonesWithoutOtherInputs() {
        // 7 Bluetooth for calls, 15 built-in, 16 FM radio, 18 telephony, 22 USB headset, 25 the sound of other apps.
        val inputs = listOf(15 to "Phone", 7 to "Headphones", 18 to "Phone", 15 to "Phone", 16 to "Phone", 22 to "USB Audio", 25 to "Phone")
        val microphones = AudioSession.microphonesOf(inputs)
        assertEquals(listOf("USB Audio", "Microphone", "Headphones"), microphones.map { it["name"] })
        assertEquals(listOf("22:USB Audio", "built-in", "7:Headphones"), microphones.map { it["id"] })
        assertEquals(emptyList<Map<String, String>>(), AudioSession.microphonesOf(listOf(18 to "Phone")))
    }
}
