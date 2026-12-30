package org.vuegodot.android

import com.google.firebase.messaging.FirebaseMessaging
import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage

/**
 * Gets the messages of Firebase, also while the app does not run. The export
 * plugin puts it into the manifest, and Firebase into the app, only when the
 * project turns push on, so nothing else may name this class before that.
 */
class PushService : FirebaseMessagingService() {
    override fun onNewToken(token: String) {
        PushEvents.token?.invoke(answer(token))
    }

    /**
     * Firebase shows a message with a `notification` itself while the app is
     * behind; all others come here. One without it is shown when it has a
     * `title` or a `message`, which is how Expo's push service sends them.
     */
    override fun onMessageReceived(remote: RemoteMessage) {
        val shown = remote.notification
        val data = PushMessage.userData(remote.data)
        val message = PushMessage(
            remote.messageId ?: "push-${System.nanoTime()}",
            shown?.title ?: data["title"].orEmpty(),
            shown?.body ?: data["message"].orEmpty(),
            data,
        )
        if (message.title.isNotEmpty() || message.body.isNotEmpty()) {
            Notifications(this).showPush(message, shown?.channelId ?: data["channelId"].orEmpty())
        }
        PushEvents.message?.invoke(mapOf("message" to message.toJson()))
    }

    internal companion object {
        fun requestToken(reply: (Map<String, Any>) -> Unit) = try {
            FirebaseMessaging.getInstance().token.addOnCompleteListener { task ->
                reply(if (task.isSuccessful) answer(task.result) else failure(task.exception))
            }
            Unit
        } catch (error: IllegalStateException) {
            // The app has no settings of a Firebase project.
            reply(failure(error))
        }

        private fun answer(token: String) = mapOf("ok" to true, "service" to "fcm", "token" to token)

        private fun failure(error: Exception?) = mapOf("ok" to false, "error" to (error?.message ?: error.toString()))
    }
}

/** Where the service gives its events while the app runs. */
internal object PushEvents {
    @Volatile var token: ((Map<String, Any>) -> Unit)? = null
    @Volatile var message: ((Map<String, Any>) -> Unit)? = null
}
