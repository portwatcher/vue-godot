package org.vuegodot.android

import android.annotation.SuppressLint
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.core.app.NotificationChannelCompat
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import org.json.JSONObject

/** Notifications of the app itself, and the ones of messages that Firebase leaves to the app. */
internal class Notifications(private val context: Context) {
    private val manager = NotificationManagerCompat.from(context)

    /** `{ id, name, description, importance }` */
    fun setChannel(options: JSONObject) {
        val importance = when (options.optString("importance")) {
            "low" -> NotificationManagerCompat.IMPORTANCE_LOW
            "high" -> NotificationManagerCompat.IMPORTANCE_HIGH
            else -> NotificationManagerCompat.IMPORTANCE_DEFAULT
        }
        manager.createNotificationChannel(
            NotificationChannelCompat.Builder(options.getString("id"), importance)
                .setName(options.getString("name"))
                .setDescription(options.optString("description").ifEmpty { null }).build(),
        )
    }

    /** `{ id, channel, title, body, openUrl }`; false when the user has turned notifications off. */
    fun show(options: JSONObject): Boolean {
        val url = options.optString("openUrl")
        val open = openApp()
        if (url.isNotEmpty()) NotificationMark.put(context, open.setAction(Intent.ACTION_VIEW).setData(Uri.parse(url)))
        return post(options.getString("id"), options.getString("channel"), options.getString("title"), options.optString("body"), open)
    }

    /** In `channel`, or in the default one when the app has not made that. */
    fun showPush(message: PushMessage, channel: String) {
        val known = channel.isNotEmpty() && manager.getNotificationChannelCompat(channel) != null
        if (!known && manager.getNotificationChannelCompat(DEFAULT_CHANNEL) == null) {
            setChannel(JSONObject(mapOf("id" to DEFAULT_CHANNEL, "name" to "Notifications")))
        }
        // An action of its own: Android would only bring a running app to the front for the one of the launcher.
        val open = PushMessage.put(context, openApp().setAction(PUSH_ACTION), message)
        post(message.id, if (known) channel else DEFAULT_CHANNEL, message.title, message.body, open)
    }

    fun cancel(id: String) = manager.cancel(id, 0)

    private fun openApp() = context.packageManager.getLaunchIntentForPackage(context.packageName) ?: Intent()

    @SuppressLint("MissingPermission")
    private fun post(id: String, channel: String, title: String, body: String, open: Intent): Boolean {
        if (!manager.areNotificationsEnabled()) return false
        // The id keeps the targets of two notifications apart.
        val target = PendingIntent.getActivity(context, id.hashCode(), open, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        val notification = NotificationCompat.Builder(context, channel)
            .setSmallIcon(R.drawable.vuegodot_notification)
            .setContentTitle(title).setContentText(body)
            .setStyle(NotificationCompat.BigTextStyle().bigText(body))
            .setContentIntent(target).setAutoCancel(true).build()
        manager.notify(id, 0, notification)
        return true
    }

    private companion object {
        const val DEFAULT_CHANNEL = "default"
        const val PUSH_ACTION = "org.vuegodot.android.PUSH"
    }
}
