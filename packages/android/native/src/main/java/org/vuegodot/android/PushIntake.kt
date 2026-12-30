package org.vuegodot.android

import android.content.Intent
import android.os.Bundle
import androidx.activity.ComponentActivity

/**
 * The message whose notification the user pressed. As with links, Android can
 * give the first intent of a task again, so the saved state says that it was
 * read.
 */
internal class PushIntake(activity: ComponentActivity, onOpened: (message: String) -> Unit) {
    init {
        val registry = activity.savedStateRegistry
        val seen = registry.consumeRestoredStateForKey(STATE_KEY) != null
        registry.registerSavedStateProvider(STATE_KEY) { Bundle().apply { putBoolean(SEEN, true) } }
        val fromRecents = (activity.intent?.flags ?: 0) and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY != 0
        if (!seen && !fromRecents) PushMessage.read(activity, activity.intent)?.let(onOpened)
        activity.addOnNewIntentListener { intent -> PushMessage.read(activity, intent)?.let(onOpened) }
    }

    private companion object {
        const val STATE_KEY = "org.vuegodot.android.push"
        const val SEEN = "seen"
    }
}
