package org.vuegodot.android

import android.content.Intent
import android.os.Bundle
import androidx.activity.ComponentActivity

/**
 * The link the app was started with, and links that arrive later.
 *
 * Android keeps the first intent of a task and gives it to the activity again
 * when it recreates it, for example when the user comes back to an app whose
 * process was killed. A link that JavaScript has already read must not run a
 * second time, so "read" is stored in the activity's saved state.
 *
 * A link is passed on as it is, with the part after "#". It can hold a sign-in
 * code, so it is never logged.
 */
internal class LinkIntake(activity: ComponentActivity, private val onLink: (url: String, source: String) -> Unit) {
    private val initial: String
    @Volatile private var taken = false

    init {
        val registry = activity.savedStateRegistry
        val restored = registry.consumeRestoredStateForKey(STATE_KEY)
        val url = linkOf(activity.intent)
        val fromRecents = (activity.intent?.flags ?: 0) and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY != 0
        taken = restored?.getBoolean(TAKEN) == true || fromRecents
        initial = if (taken) "" else url
        registry.registerSavedStateProvider(STATE_KEY) { Bundle().apply { putBoolean(TAKEN, taken) } }
        activity.addOnNewIntentListener { intent -> linkOf(intent).takeIf { it.isNotEmpty() }?.let { onLink(it, sourceOf(intent)) } }
    }

    fun takeInitial(): String {
        taken = true
        return initial
    }

    private fun linkOf(intent: Intent?): String =
        if (intent?.action == Intent.ACTION_VIEW) intent.dataString.orEmpty() else ""

    private fun sourceOf(intent: Intent) = if (intent.getStringExtra(SOURCE) == "notification") "notification" else "link"

    companion object {
        /** Extra of the links that the app's own notifications open. */
        const val SOURCE = "org.vuegodot.android.source"
        private const val STATE_KEY = "org.vuegodot.android.link"
        private const val TAKEN = "taken"
    }
}
