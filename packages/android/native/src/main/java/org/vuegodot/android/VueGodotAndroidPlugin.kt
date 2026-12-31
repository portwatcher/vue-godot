package org.vuegodot.android

import android.app.Activity
import android.content.Context
import android.os.Build
import android.os.Handler
import android.os.HandlerThread
import android.os.Looper
import android.os.Vibrator
import android.view.HapticFeedbackConstants
import android.view.View
import androidx.activity.ComponentActivity
import androidx.core.os.ConfigurationCompat
import java.io.File
import java.util.TimeZone
import java.util.concurrent.Executors
import org.godotengine.godot.Dictionary
import org.godotengine.godot.Godot
import org.godotengine.godot.plugin.GodotPlugin
import org.godotengine.godot.plugin.SignalInfo
import org.godotengine.godot.plugin.UsedByGodot
import org.json.JSONObject

/**
 * The `VueGodotAndroid` singleton. Only @vue-godot/android calls it
 * (src/native/bridge.ts); its methods are not a public API.
 *
 * Everything that happens on the Android side goes through one [EventQueue]:
 * the signal says that something waits, `takeEvents` returns it in order.
 */
class VueGodotAndroidPlugin(godot: Godot) : GodotPlugin(godot) {
    private val handler = Handler(Looper.getMainLooper())
    private val events = EventQueue { emitSignal(EVENTS_PENDING) }
    private val pages = BrowserPages { events.addReply("browser", it) }
    private val storage = worker("vuegodot-secure-storage")
    private val fileWorker = worker("vuegodot-files")
    private val secrets by lazy {
        SecureStore(File(context!!.noBackupFilesDir, "vuegodot_secure"), KeystoreKeySource())
    }
    private var links: LinkIntake? = null
    private var back: BackRequests? = null
    private var insets: WindowInsetsWatch? = null
    private var files: FileExchange? = null
    private var permissions: RuntimePermissions? = null
    @Volatile private var microphone: MicrophoneCapture? = null
    @Volatile private var camera: CameraStream? = null
    private val videos by lazy {
        VideoPlayers(context!!, handler, { events.add("video-frame", latestOnly = true) }, { events.addReply("video", it) })
    }
    private val cameraThread by lazy { Handler(HandlerThread("vuegodot-camera").apply { start() }.looper) }
    /** "active", "inactive" or "background". */
    @Volatile private var state = "inactive"
    private val audio by lazy {
        AudioSession(context!!, { events.add("audio-focus", it) }, { events.add("audio-route", it) })
    }
    private val network by lazy { NetworkWatch(context!!) { events.add("network", it, latestOnly = true) } }
    private val sensors by lazy { MotionSensors(context!!) }
    private val notifications by lazy { Notifications(context!!) }
    private val downloads by lazy {
        Downloads(context!!, { events.add("download-progress", it, latestOnly = true) }, { events.addReply("download", it) })
    }

    override fun getPluginName() = "VueGodotAndroid"

    override fun getPluginSignals() = setOf(
        SignalInfo(EVENTS_PENDING),
        // The sound for native and GDScript objects, without JavaScript.
        SignalInfo(MICROPHONE_BLOCK, ByteArray::class.java, Int::class.javaObjectType),
    )

    override fun onMainCreate(activity: Activity?): View? {
        val owner = activity as? ComponentActivity ?: return null
        links = LinkIntake(owner) { url, source -> events.add("link", mapOf("url" to url, "source" to source)) }
        PushEvents.token = { events.add("push-token", it) }
        PushEvents.message = { events.add("push-message", it) }
        PushIntake(owner) { events.add("push-opened", mapOf("message" to it)) }
        back = BackRequests(owner) { data, latestOnly -> events.add(if (latestOnly) "back-progress" else "back", data, latestOnly) }
        insets = WindowInsetsWatch(owner) { events.add("insets", it, latestOnly = true) }
        files = FileExchange(owner, fileWorker) { events.addReply("files", it) }
        permissions = RuntimePermissions(owner) { events.addReply("permission", it) }
        return null
    }

    override fun onMainPause() {
        appState("inactive")
        // Android can tell about the background some seconds later.
        endInactiveCapture()
        sensors.pause()
        pages.onPause()
    }

    override fun onMainStop() {
        appState("background")
        microphone?.stop("background")
        videos.pauseAll()
    }

    override fun onMainResume() {
        appState("active")
        sensors.resume()
        pages.onResume()
        // After the activity's own `onResume`.
        handler.post { insets?.restoreBars() }
    }

    private fun endInactiveCapture() {
        if (state == "active") return
        microphone?.takeUnless { it.keepWhileInactive }?.stop("inactive")
        camera?.close("background")
    }

    private fun appState(state: String) {
        this.state = state
        Diagnostics.log { "app $state" }
        events.add("app-state", mapOf("state" to state, "at" to System.currentTimeMillis()))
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

    @UsedByGodot
    fun pickFiles(id: Int, options: String) = runOnHostThread { files?.pick(id, JSONObject(options)) }

    @UsedByGodot
    fun saveFile(id: Int, options: String) = runOnHostThread { files?.save(id, JSONObject(options)) }

    @UsedByGodot
    fun share(id: Int, options: String) = runOnHostThread { files?.share(id, JSONObject(options)) }

    @UsedByGodot
    fun queryPermission(name: String): String = permissions?.query(name) ?: "unknown"

    @UsedByGodot
    fun requestPermission(id: Int, name: String) = runOnHostThread { permissions?.request(id, name) }

    @UsedByGodot
    fun openAppSettings() = runOnHostThread { permissions?.openSettings() }

    @UsedByGodot
    fun startMicrophone(id: Int, options: String) {
        microphone?.stop("stopped")
        val wanted = JSONObject(options)
        val capture = MicrophoneCapture(
            id, wanted.getInt("sampleRate"), wanted.getInt("blockMs"), wanted.getInt("maxQueueMs"), wanted.getBoolean("voiceProcessing"),
            wanted.getBoolean("keepWhileInactive"),
            MicrophoneOutputs(wanted.getJSONObject("outputs")),
            { events.add("microphone-blocks", latestOnly = true) },
            { pcm, sampleRate -> emitSignal(MICROPHONE_BLOCK, pcm, sampleRate) },
            { events.add("microphone-level", it, latestOnly = true) },
            { events.addReply("microphone", it) },
        )
        microphone = capture
        when (state) {
            "background" -> return capture.stop("background")
            // The answer to a permission question comes just before the app is active again.
            "inactive" -> handler.postDelayed({ if (microphone === capture) endInactiveCapture() }, RESUME_WAIT_MS)
        }
        capture.start()
    }

    @UsedByGodot
    fun stopMicrophone(id: Int) {
        microphone?.takeIf { it.id == id }?.stop("stopped")
    }

    @UsedByGodot
    fun setMicrophoneOutputs(id: Int, outputs: String) {
        microphone?.takeIf { it.id == id }?.outputs = MicrophoneOutputs(JSONObject(outputs))
    }

    /** The waiting blocks of the last capture that was started. */
    @UsedByGodot
    fun takeMicrophoneBlocks(id: Int): Dictionary {
        val blocks = microphone?.takeIf { it.id == id }?.blocks?.take().orEmpty()
        return dictionary(
            mapOf(
                "blocks" to blocks.map {
                    mapOf("pcm" to it.pcm, "rms" to it.rms, "peak" to it.peak, "droppedBefore" to it.droppedBefore)
                },
            ),
        )
    }

    @UsedByGodot
    fun openCamera(id: Int, options: String) {
        camera?.close("stopped")
        val stream = CameraStream(
            id, context!!, cameraThread, JSONObject(options),
            { events.add("camera-frame", latestOnly = true) },
            { events.addReply("camera", it) },
        )
        camera = stream
        when (state) {
            "background" -> return stream.close("background")
            // The answer to a permission question comes just before the app is active again.
            "inactive" -> handler.postDelayed({ if (camera === stream) endInactiveCapture() }, RESUME_WAIT_MS)
        }
        stream.open()
    }

    @UsedByGodot
    fun closeCamera(id: Int) {
        camera?.takeIf { it.id == id }?.close("stopped")
    }

    /** Empty when Godot has the newest picture already. */
    @UsedByGodot
    fun takeCameraFrame(id: Int): Dictionary {
        val picture = camera?.takeIf { it.id == id }?.take() ?: return Dictionary()
        return dictionary(mapOf("width" to picture.width, "height" to picture.height, "rgba" to picture.rgba))
    }

    @UsedByGodot
    fun readCameraGrey(id: Int, width: Int, height: Int): ByteArray = camera?.takeIf { it.id == id }?.grey(width, height) ?: ByteArray(0)

    @UsedByGodot
    fun takeCameraJpeg(id: Int, replyId: Int, long: Int, short: Int, quality: Int) {
        val reply = { data: Map<String, Any> -> events.addReply("camera-jpeg", data + ("id" to replyId)) }
        camera?.takeIf { it.id == id }?.jpeg(long, short, quality, reply) ?: reply(CameraStream.NO_JPEG)
    }

    @UsedByGodot
    fun openVideo(id: Int, options: String) = videos.open(id, JSONObject(options))

    @UsedByGodot
    fun playVideo(id: Int) {
        videos[id]?.play()
    }

    @UsedByGodot
    fun pauseVideo(id: Int) {
        videos[id]?.pause()
    }

    @UsedByGodot
    fun seekVideo(id: Int, ms: Int) {
        videos[id]?.seek(ms)
    }

    /** Thousandths. */
    @UsedByGodot
    fun setVideo(id: Int, volume: Int, rate: Int) {
        videos[id]?.set(volume, rate)
    }

    @UsedByGodot
    fun readVideoPosition(id: Int): Int = videos[id]?.position() ?: 0

    @UsedByGodot
    fun readVideoBuffered(id: Int): IntArray = videos[id]?.buffered() ?: IntArray(0)

    /** Empty when Godot has the newest picture already. Godot's thread has its graphics context here. */
    @UsedByGodot
    fun takeVideoFrame(id: Int): Dictionary = dictionary(videos[id]?.take().orEmpty())

    @UsedByGodot
    fun closeVideo(id: Int) = videos.close(id)

    @UsedByGodot
    fun requestAudioFocus(id: Int, voice: Boolean, mayDuck: Boolean): Boolean = audio.requestFocus(id, voice, mayDuck)

    @UsedByGodot
    fun releaseAudioFocus(id: Int) = audio.releaseFocus(id)

    @UsedByGodot
    fun readAudioOutput(): String = audio.output()

    @UsedByGodot
    fun readMicrophones(): Dictionary = dictionary(mapOf("devices" to audio.microphones()))

    @UsedByGodot
    fun watchAudioRoute(on: Boolean) = runOnHostThread { audio.watchRoute(on) }

    /** Language tags of the user, best first, separated by commas. */
    @UsedByGodot
    fun readLocales(): String = ConfigurationCompat.getLocales(context!!.resources.configuration).toLanguageTags()

    @UsedByGodot
    fun readTimeZone(): String = TimeZone.getDefault().id

    @UsedByGodot
    fun readNetwork(): Dictionary = dictionary(network.read())

    @UsedByGodot
    fun watchNetwork(on: Boolean) = network.watch(on)

    /** False on a device that cannot vibrate. Needs no permission and follows the user's touch feedback setting. */
    @UsedByGodot
    fun hapticFeedback(kind: String): Boolean {
        val modern = Build.VERSION.SDK_INT >= Build.VERSION_CODES.R
        val constant = when (kind) {
            "tick" -> HapticFeedbackConstants.CLOCK_TICK
            "click" -> HapticFeedbackConstants.VIRTUAL_KEY
            "confirm" -> if (modern) HapticFeedbackConstants.CONFIRM else HapticFeedbackConstants.VIRTUAL_KEY
            "reject" -> if (modern) HapticFeedbackConstants.REJECT else HapticFeedbackConstants.LONG_PRESS
            else -> HapticFeedbackConstants.LONG_PRESS
        }
        runOnHostThread { activity?.window?.decorView?.performHapticFeedback(constant) }
        @Suppress("DEPRECATION")
        return (context!!.getSystemService(Context.VIBRATOR_SERVICE) as? Vibrator)?.hasVibrator() == true
    }

    @UsedByGodot
    fun startSensor(kind: String, hz: Int): Boolean = sensors.start(kind, hz)

    @UsedByGodot
    fun readSensor(kind: String): Dictionary = dictionary(sensors.read(kind))

    @UsedByGodot
    fun stopSensor(kind: String) = sensors.stop(kind)

    @UsedByGodot
    fun setNotificationChannel(options: String) = notifications.setChannel(JSONObject(options))

    @UsedByGodot
    fun showNotification(options: String): Boolean = notifications.show(JSONObject(options))

    @UsedByGodot
    fun cancelNotification(id: String) = notifications.cancel(id)

    /** JavaScript calls it only when push is on; without that there is no Firebase in the app. */
    @UsedByGodot
    fun requestPushToken() = PushService.requestToken { events.addReply("push-token", it) }

    @UsedByGodot
    fun startDownload(id: Int, options: String) = downloads.start(id, JSONObject(options))

    @UsedByGodot
    fun cancelDownload(id: Int) = downloads.cancel(id)

    private fun dictionary(values: Map<String, Any>): Dictionary = Dictionary().apply {
        for ((key, value) in values) put(key, if (value is List<*>) value.map(::plain).toTypedArray<Any>() else value)
    }

    @Suppress("UNCHECKED_CAST")
    private fun plain(value: Any?): Any = if (value is Map<*, *>) dictionary(value as Map<String, Any>) else value!!

    private fun worker(name: String) = Executors.newSingleThreadExecutor { Thread(it, name).apply { isDaemon = true } }

    private companion object {
        const val EVENTS_PENDING = "events_pending"
        const val MICROPHONE_BLOCK = "microphone_block"
        const val RESUME_WAIT_MS = 1000L
    }
}
