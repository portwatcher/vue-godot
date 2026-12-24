package org.vuegodot.android

import android.Manifest
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.activity.ComponentActivity
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.app.ActivityCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat

/**
 * Permissions that Android asks the user for.
 *
 * "denied" means that Android will not ask again; only its settings help then.
 * Android does not say so directly: it shows no explanation wish both before
 * the first question and after the last one, so the first refusal is stored.
 * In the settings the user can choose "ask every time", which Android does not
 * say either: a visit there makes a stored refusal unsure until the next question.
 */
internal class RuntimePermissions(private val activity: ComponentActivity, private val reply: (Map<String, Any>) -> Unit) {
    private val refusals = activity.getSharedPreferences("vuegodot_permissions", Context.MODE_PRIVATE)
    private var waiting: Pair<Int, String>? = null

    private val dialog = activity.activityResultRegistry.register("vuegodot.permission", ActivityResultContracts.RequestPermission()) {
        val (id, name) = waiting ?: return@register
        waiting = null
        if (refusals.getBoolean(unsure(name), false)) refusals.edit().remove(unsure(name)).putBoolean(name, true).apply()
        reply(mapOf("id" to id, "state" to query(name)))
    }

    fun query(name: String): String {
        if (name == "notifications" && Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) {
            return if (NotificationManagerCompat.from(activity).areNotificationsEnabled()) "granted" else "denied"
        }
        val permission = androidName(name) ?: return "unknown"
        val granted = ContextCompat.checkSelfPermission(activity, permission) == PackageManager.PERMISSION_GRANTED
        val mayExplain = ActivityCompat.shouldShowRequestPermissionRationale(activity, permission)
        if (granted) refusals.edit().remove(name).remove(unsure(name)).apply()
        if (mayExplain) refusals.edit().putBoolean(name, true).apply()
        return stateOf(granted, mayExplain, refusals.getBoolean(name, false))
    }

    /** Ask, also when the last answer looked final: the user may have changed it in the settings. */
    fun request(id: Int, name: String) {
        val permission = androidName(name)
        val state = query(name)
        if (permission == null || state == "granted" || waiting != null) return reply(mapOf("id" to id, "state" to state))
        waiting = id to name
        dialog.launch(permission)
    }

    fun openSettings() {
        val refused = refusals.all.keys.filter { it in NAMES }
        refusals.edit().apply { refused.forEach { remove(it).putBoolean(unsure(it), true) } }.apply()
        val details = Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", activity.packageName, null))
        activity.startActivity(details)
    }

    private fun androidName(name: String): String? = when (name) {
        "camera" -> Manifest.permission.CAMERA
        "microphone" -> Manifest.permission.RECORD_AUDIO
        "notifications" -> if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) Manifest.permission.POST_NOTIFICATIONS else null
        else -> null
    }

    private fun unsure(name: String) = "$name.unsure"

    companion object {
        private val NAMES = setOf("camera", "microphone", "notifications")

        fun stateOf(granted: Boolean, mayExplain: Boolean, refusedBefore: Boolean): String = when {
            granted -> "granted"
            refusedBefore && !mayExplain -> "denied"
            else -> "prompt"
        }
    }
}
