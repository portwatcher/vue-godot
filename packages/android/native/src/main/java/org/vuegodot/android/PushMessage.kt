package org.vuegodot.android

import android.content.Context
import android.content.Intent
import org.json.JSONObject

/** A message of a server, as JavaScript gets it. */
internal data class PushMessage(val id: String, val title: String, val body: String, val data: Map<String, String>) {
    fun toJson(): String =
        JSONObject(mapOf("id" to id, "title" to title, "body" to body, "data" to JSONObject(data))).toString()

    companion object {
        private const val EXTRA = "org.vuegodot.android.push"
        private const val FIREBASE_ID = "google.message_id"
        /** What Firebase adds for itself. */
        private val OWN_KEYS = Regex("^(google\\.|gcm\\.).*|^(from|collapse_key)$")

        fun userData(values: Map<String, String>) = values.filterKeys { !OWN_KEYS.matches(it) }

        fun put(context: Context, intent: Intent, message: PushMessage): Intent =
            NotificationMark.put(context, intent).putExtra(EXTRA, message.toJson())

        /** The message whose notification started the app: one of this add-on, or one that Firebase showed itself. */
        @Suppress("DEPRECATION")
        fun read(context: Context, intent: Intent?): String? = try {
            val extras = intent?.extras
            val id = extras?.getString(FIREBASE_ID)
            when {
                intent == null || extras == null -> null
                extras.containsKey(EXTRA) -> extras.getString(EXTRA).takeIf { NotificationMark.isOn(context, intent) }
                id != null -> {
                    val values = extras.keySet().mapNotNull { key -> (extras.get(key) as? String)?.let { key to it } }.toMap()
                    PushMessage(id, "", "", userData(values)).toJson()
                }
                else -> null
            }
        } catch (_: RuntimeException) {
            // Extras of another app that cannot be read.
            null
        }
    }
}
