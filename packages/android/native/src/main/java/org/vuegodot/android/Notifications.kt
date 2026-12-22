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

/** Notifications of the app itself; there is no remote push. */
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
    @SuppressLint("MissingPermission")
    fun show(options: JSONObject): Boolean {
        if (!manager.areNotificationsEnabled()) return false
        val id = options.getString("id")
        val url = options.optString("openUrl")
        val open = context.packageManager.getLaunchIntentForPackage(context.packageName) ?: Intent()
        if (url.isNotEmpty()) open.setAction(Intent.ACTION_VIEW).setData(Uri.parse(url)).putExtra(LinkIntake.SOURCE, "notification")
        // The id keeps the targets of two notifications apart.
        val target = PendingIntent.getActivity(context, id.hashCode(), open, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        val body = options.optString("body")
        val notification = NotificationCompat.Builder(context, options.getString("channel"))
            .setSmallIcon(R.drawable.vuegodot_notification)
            .setContentTitle(options.getString("title")).setContentText(body)
            .setStyle(NotificationCompat.BigTextStyle().bigText(body))
            .setContentIntent(target).setAutoCancel(true).build()
        manager.notify(id, 0, notification)
        return true
    }

    fun cancel(id: String) = manager.cancel(id, 0)
}
