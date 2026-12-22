package org.vuegodot.android

import android.util.Log

/**
 * Messages for finding faults, off by default:
 * `adb shell setprop log.tag.VueGodotAndroid DEBUG`, then start the app.
 * Links can hold sign-in codes: never pass a link or a value of the app here.
 */
internal object Diagnostics {
    private const val TAG = "VueGodotAndroid"

    fun log(message: () -> String) {
        if (Log.isLoggable(TAG, Log.DEBUG)) Log.d(TAG, message())
    }
}
