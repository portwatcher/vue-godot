package org.vuegodot.android

import androidx.activity.BackEventCompat
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback

/** The back button and the back gesture, while JavaScript wants them. */
internal class BackRequests(activity: ComponentActivity, private val onEvent: (Map<String, Any>, Boolean) -> Unit) {
    private val callback = object : OnBackPressedCallback(false) {
        override fun handleOnBackStarted(backEvent: BackEventCompat) {
            Diagnostics.log { "back started" }
            progress(backEvent)
        }

        override fun handleOnBackProgressed(backEvent: BackEventCompat) = progress(backEvent)
        override fun handleOnBackCancelled() {
            Diagnostics.log { "back cancelled" }
            onEvent(mapOf("phase" to "cancel"), false)
        }

        override fun handleOnBackPressed() {
            Diagnostics.log { "back pressed" }
            onEvent(mapOf("phase" to "back"), false)
        }
    }

    init {
        activity.onBackPressedDispatcher.addCallback(activity, callback)
    }

    fun setEnabled(enabled: Boolean) {
        Diagnostics.log { "back enabled=$enabled" }
        callback.isEnabled = enabled
    }

    private fun progress(event: BackEventCompat) = onEvent(
        mapOf(
            "phase" to "progress",
            "progress" to event.progress.toDouble(),
            "edge" to if (event.swipeEdge == BackEventCompat.EDGE_RIGHT) "right" else "left",
        ),
        true,
    )
}
