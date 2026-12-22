package org.vuegodot.android

import android.content.Context
import android.content.Intent
import java.util.UUID

/**
 * Marks the links of the app's own notifications. Other apps and web pages can
 * start the app with any extra, so the mark is a secret of this installation.
 */
internal object NotificationMark {
    private const val EXTRA = "org.vuegodot.android.notification"
    private const val SECRET = "secret"

    fun put(context: Context, intent: Intent): Intent = intent.putExtra(EXTRA, secret(context))

    fun isOn(context: Context, intent: Intent): Boolean = try {
        intent.getStringExtra(EXTRA) == secret(context)
    } catch (_: RuntimeException) {
        // Extras of another app that cannot be read.
        false
    }

    @Synchronized
    private fun secret(context: Context): String {
        val store = context.getSharedPreferences("vuegodot_notifications", Context.MODE_PRIVATE)
        return store.getString(SECRET, null)
            ?: UUID.randomUUID().toString().also { store.edit().putString(SECRET, it).apply() }
    }
}
