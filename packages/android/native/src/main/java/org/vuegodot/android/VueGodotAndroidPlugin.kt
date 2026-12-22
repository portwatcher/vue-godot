package org.vuegodot.android

import android.app.Activity
import android.view.View
import androidx.activity.ComponentActivity
import java.io.File
import java.util.concurrent.Executors
import org.godotengine.godot.Dictionary
import org.godotengine.godot.Godot
import org.godotengine.godot.plugin.GodotPlugin
import org.godotengine.godot.plugin.SignalInfo
import org.godotengine.godot.plugin.UsedByGodot

/**
 * The `VueGodotAndroid` singleton. Only @vue-godot/android calls it
 * (src/native/bridge.ts); its methods are not a public API.
 *
 * Everything that happens on the Android side goes through one [EventQueue]:
 * the signal says that something waits, `takeEvents` returns it in order.
 */
class VueGodotAndroidPlugin(godot: Godot) : GodotPlugin(godot) {
    private val events = EventQueue { emitSignal(EVENTS_PENDING) }
    private val pages = BrowserPages { events.addReply("browser", it) }
    private val storage = Executors.newSingleThreadExecutor { Thread(it, "vuegodot-secure-storage") }
    private val secrets by lazy {
        SecureStore(File(context!!.noBackupFilesDir, "vuegodot_secure"), KeystoreKeySource())
    }
    private var links: LinkIntake? = null
    private var back: BackRequests? = null
    private var insets: WindowInsetsWatch? = null

    override fun getPluginName() = "VueGodotAndroid"

    override fun getPluginSignals() = setOf(SignalInfo(EVENTS_PENDING))

    override fun onMainCreate(activity: Activity?): View? {
        val owner = activity as? ComponentActivity ?: return null
        links = LinkIntake(owner) { events.add("link", mapOf("url" to it)) }
        back = BackRequests(owner) { data, latestOnly -> events.add(if (latestOnly) "back-progress" else "back", data, latestOnly) }
        insets = WindowInsetsWatch(owner) { events.add("insets", it, latestOnly = true) }
        return null
    }

    override fun onMainPause() = pages.onPause()

    override fun onMainResume() = pages.onResume()

    override fun onMainDestroy() {
        storage.shutdown()
    }

    @UsedByGodot
    fun getAddonVersion(): String = BuildConfig.ADDON_VERSION

    @UsedByGodot
    fun takeEvents(): Dictionary {
        val batch = events.take()
        return Dictionary().apply {
            put("dropped", batch.dropped)
            put("events", batch.events.map(::dictionary).toTypedArray<Any>())
        }
    }

    @UsedByGodot
    fun takeInitialUrl(): String = links?.takeInitial().orEmpty()

    @UsedByGodot
    fun openPage(id: Int, url: String, toolbarColor: String) = runOnHostThread {
        activity?.let { pages.open(it, id, url, toolbarColor) }
    }

    @UsedByGodot
    fun secureStorage(id: Int, operation: String, store: String, item: String, value: String) {
        storage.execute {
            val reply = try {
                val found = when (operation) {
                    "read" -> secrets.read(store, item)
                    "write" -> null.also { secrets.write(store, item, value) }
                    "delete" -> null.also { secrets.remove(store, item) }
                    else -> throw IllegalArgumentException("Unknown operation $operation")
                }
                mapOf("ok" to true, "found" to (found != null), "value" to found.orEmpty())
            } catch (error: Exception) {
                mapOf("ok" to false, "reason" to SecureStore.reasonOf(error), "error" to (error.message ?: error.toString()))
            }
            events.addReply("secure-storage", reply + ("id" to id))
        }
    }

    @UsedByGodot
    fun readInsets(): Dictionary = dictionary(insets?.read().orEmpty())

    @UsedByGodot
    fun setSystemBars(style: String, navigationBar: Boolean) = runOnHostThread { insets?.setBars(style, navigationBar) }

    @UsedByGodot
    fun setBackEnabled(enabled: Boolean) = runOnHostThread { back?.setEnabled(enabled) }

    @UsedByGodot
    fun leaveApp() = runOnHostThread { activity?.moveTaskToBack(true) }

    private fun dictionary(values: Map<String, Any>) = Dictionary().apply { putAll(values) }

    private companion object {
        const val EVENTS_PENDING = "events_pending"
    }
}
