package org.vuegodot.android

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.media.AudioAttributes
import android.media.AudioDeviceCallback
import android.media.AudioDeviceInfo
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import androidx.core.content.ContextCompat

/** Audio focus, and where the sound goes. */
internal class AudioSession(
    private val context: Context,
    private val onFocus: (Map<String, Any>) -> Unit,
    private val onRoute: (Map<String, Any>) -> Unit,
) {
    private val manager = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
    private val handler = Handler(Looper.getMainLooper())
    private val releases = HashMap<Int, () -> Unit>()
    private var watching = false
    private var lastOutput = ""

    /** False when Android refuses, for example during a call. */
    @Synchronized
    fun requestFocus(id: Int, voice: Boolean, mayDuck: Boolean): Boolean {
        val gain = when {
            mayDuck -> AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK
            voice -> AudioManager.AUDIOFOCUS_GAIN_TRANSIENT
            else -> AudioManager.AUDIOFOCUS_GAIN
        }
        val listener = AudioManager.OnAudioFocusChangeListener { change ->
            val state = when (change) {
                AudioManager.AUDIOFOCUS_LOSS -> "lost"
                AudioManager.AUDIOFOCUS_LOSS_TRANSIENT -> "paused"
                AudioManager.AUDIOFOCUS_LOSS_TRANSIENT_CAN_DUCK -> "duck"
                else -> "gained"
            }
            onFocus(mapOf("id" to id, "state" to state))
        }
        val granted: Int
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val attributes = AudioAttributes.Builder()
                .setUsage(if (voice) AudioAttributes.USAGE_VOICE_COMMUNICATION else AudioAttributes.USAGE_MEDIA)
                .setContentType(if (voice) AudioAttributes.CONTENT_TYPE_SPEECH else AudioAttributes.CONTENT_TYPE_MUSIC).build()
            val request = AudioFocusRequest.Builder(gain).setAudioAttributes(attributes)
                // The app hears about ducking and lowers its own volume.
                .setWillPauseWhenDucked(true).setOnAudioFocusChangeListener(listener, handler).build()
            granted = manager.requestAudioFocus(request)
            releases[id] = { manager.abandonAudioFocusRequest(request) }
        } else {
            val stream = if (voice) AudioManager.STREAM_VOICE_CALL else AudioManager.STREAM_MUSIC
            @Suppress("DEPRECATION")
            granted = manager.requestAudioFocus(listener, stream, gain)
            @Suppress("DEPRECATION")
            releases[id] = { manager.abandonAudioFocus(listener) }
        }
        if (granted != AudioManager.AUDIOFOCUS_REQUEST_GRANTED) releases.remove(id)
        return granted == AudioManager.AUDIOFOCUS_REQUEST_GRANTED
    }

    @Synchronized
    fun releaseFocus(id: Int) {
        releases.remove(id)?.invoke()
    }

    private val devices = object : AudioDeviceCallback() {
        override fun onAudioDevicesAdded(added: Array<out AudioDeviceInfo>?) = reportRoute(false)
        override fun onAudioDevicesRemoved(removed: Array<out AudioDeviceInfo>?) = reportRoute(false)
    }

    private val noisy = object : BroadcastReceiver() {
        override fun onReceive(context: Context?, intent: Intent?) = reportRoute(true)
    }

    fun watchRoute(on: Boolean) {
        if (on == watching) return
        watching = on
        if (on) {
            lastOutput = output()
            manager.registerAudioDeviceCallback(devices, handler)
            ContextCompat.registerReceiver(context, noisy, IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY), ContextCompat.RECEIVER_NOT_EXPORTED)
        } else {
            manager.unregisterAudioDeviceCallback(devices)
            context.unregisterReceiver(noisy)
        }
    }

    private fun reportRoute(becomingNoisy: Boolean) {
        val now = output()
        if (now == lastOutput && !becomingNoisy) return
        lastOutput = now
        onRoute(mapOf("output" to now, "becomingNoisy" to becomingNoisy))
    }

    fun output(): String = outputOf(manager.getDevices(AudioManager.GET_DEVICES_OUTPUTS).map { it.type })

    companion object {
        /** Android plays media on the first of these that is connected. */
        fun outputOf(types: List<Int>): String = when {
            types.any { it in BLUETOOTH } -> "bluetooth"
            types.any { it in WIRED } -> "wired"
            AudioDeviceInfo.TYPE_BUILTIN_SPEAKER in types -> "speaker"
            AudioDeviceInfo.TYPE_BUILTIN_EARPIECE in types -> "earpiece"
            else -> "other"
        }

        private val BLUETOOTH = setOf(
            AudioDeviceInfo.TYPE_BLUETOOTH_A2DP, AudioDeviceInfo.TYPE_BLUETOOTH_SCO, AudioDeviceInfo.TYPE_HEARING_AID,
            AudioDeviceInfo.TYPE_BLE_HEADSET, AudioDeviceInfo.TYPE_BLE_SPEAKER,
        )
        private val WIRED = setOf(
            AudioDeviceInfo.TYPE_WIRED_HEADSET, AudioDeviceInfo.TYPE_WIRED_HEADPHONES,
            AudioDeviceInfo.TYPE_USB_HEADSET, AudioDeviceInfo.TYPE_USB_DEVICE,
        )
    }
}
