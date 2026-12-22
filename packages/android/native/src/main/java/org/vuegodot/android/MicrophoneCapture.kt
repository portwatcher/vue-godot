package org.vuegodot.android

import android.annotation.SuppressLint
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioRecord
import android.media.AudioRecordingConfiguration
import android.media.MediaRecorder
import android.media.audiofx.AcousticEchoCanceler
import android.media.audiofx.AudioEffect
import android.media.audiofx.NoiseSuppressor
import android.os.Build
import android.os.Process
import java.util.concurrent.Executor
import kotlin.concurrent.thread

/**
 * The microphone as 16-bit mono blocks, read on a thread of its own.
 *
 * The plugin ends it when the app is not in front any more. It ends itself
 * when Android silences it for another app or a call.
 */
@SuppressLint("MissingPermission") // The plugin checks it before a start.
internal class MicrophoneCapture(
    val id: Int,
    private val sampleRate: Int,
    blockMs: Int,
    maxQueueMs: Int,
    private val voiceProcessing: Boolean,
    val keepWhileInactive: Boolean,
    private val onBlocks: () -> Unit,
    private val onEvent: (Map<String, Any>) -> Unit,
) {
    val blocks = AudioBlocks(maxOf(2, maxQueueMs / blockMs))
    private val blockBytes = sampleRate * blockMs / 1000 * 2
    private val lock = Any()
    private var record: AudioRecord? = null
    private var ended = false

    fun start() {
        thread(name = "vuegodot-microphone") {
            Process.setThreadPriority(Process.THREAD_PRIORITY_URGENT_AUDIO)
            try {
                run()
            } catch (error: Exception) {
                end("failed", error.message ?: error.javaClass.simpleName)
            }
        }
    }

    /** End it from outside; [reason] "stopped" is the app's own wish. */
    fun stop(reason: String) = end(reason)

    private fun run() {
        val format = AudioFormat.Builder().setSampleRate(sampleRate)
            .setEncoding(AudioFormat.ENCODING_PCM_16BIT).setChannelMask(AudioFormat.CHANNEL_IN_MONO).build()
        val smallest = AudioRecord.getMinBufferSize(sampleRate, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT)
        val source = if (voiceProcessing) MediaRecorder.AudioSource.VOICE_COMMUNICATION else MediaRecorder.AudioSource.VOICE_RECOGNITION
        val recorder = AudioRecord.Builder().setAudioSource(source).setAudioFormat(format)
            .setBufferSizeInBytes(maxOf(smallest, blockBytes * 4)).build()
        val effects = ArrayList<AudioEffect>()
        try {
            synchronized(lock) {
                if (ended) return
                record = recorder
            }
            if (voiceProcessing) {
                if (AcousticEchoCanceler.isAvailable()) AcousticEchoCanceler.create(recorder.audioSessionId)?.let(effects::add)
                if (NoiseSuppressor.isAvailable()) NoiseSuppressor.create(recorder.audioSessionId)?.let(effects::add)
                effects.forEach { it.enabled = true }
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                recorder.registerAudioRecordingCallback(Executor(Runnable::run), object : AudioManager.AudioRecordingCallback() {
                    override fun onRecordingConfigChanged(configs: List<AudioRecordingConfiguration>) {
                        if (configs.any { it.clientAudioSessionId == recorder.audioSessionId && it.isClientSilenced }) end("interrupted")
                    }
                })
            }
            recorder.startRecording()
            if (recorder.recordingState != AudioRecord.RECORDSTATE_RECORDING) return end("failed", "The microphone is in use or not available.")
            onEvent(
                mapOf(
                    "id" to id,
                    "state" to "started",
                    "echoCancellation" to effects.any { it is AcousticEchoCanceler && it.enabled },
                    "noiseSuppression" to effects.any { it is NoiseSuppressor && it.enabled },
                ),
            )
            read(recorder)
        } finally {
            effects.forEach { it.release() }
            recorder.release()
        }
    }

    private fun read(recorder: AudioRecord) {
        while (true) {
            val block = ByteArray(blockBytes)
            var filled = 0
            while (filled < blockBytes) {
                val count = recorder.read(block, filled, blockBytes - filled)
                if (synchronized(lock) { ended }) return
                if (count == AudioRecord.ERROR_DEAD_OBJECT) return end("device-lost")
                if (count < 0) return end("failed", "The microphone gave the error $count.")
                filled += count
            }
            blocks.put(block)
            onBlocks()
        }
    }

    private fun end(reason: String, error: String = "") {
        val recorder = synchronized(lock) {
            if (ended) return
            ended = true
            record
        }
        // Lets a waiting read return; the capture thread releases the device.
        try {
            recorder?.stop()
        } catch (_: IllegalStateException) {
            // It had not started.
        }
        onEvent(mapOf("id" to id, "state" to "ended", "reason" to reason, "error" to error))
    }
}
