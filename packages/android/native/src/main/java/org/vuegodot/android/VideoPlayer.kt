package org.vuegodot.android

import android.content.Context
import android.graphics.SurfaceTexture
import android.net.Uri
import android.os.Handler
import android.os.SystemClock
import android.view.Surface
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.MimeTypes
import androidx.media3.common.PlaybackException
import androidx.media3.common.PlaybackParameters
import androidx.media3.common.Player
import androidx.media3.common.VideoSize
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.DefaultDataSource
import androidx.media3.datasource.DefaultHttpDataSource
import androidx.media3.exoplayer.DefaultLoadControl
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.LoadControl
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import java.util.Collections
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.math.roundToInt
import org.json.JSONObject

/**
 * One video of a page. The decoder writes into a texture of Godot, so the processor copies no picture.
 *
 * The player lives on the main thread, the one of [handler]. Godot's thread calls the functions that are not private;
 * [take] needs its graphics context.
 */
@UnstableApi
internal class VideoPlayer(
    context: Context,
    private val handler: Handler,
    options: JSONObject,
    private val onFrame: () -> Unit,
    private val onEvent: (Map<String, Any>) -> Unit,
) : Player.Listener {
    /** Where the video stood at a moment. Godot's thread counts on from there, because it must not ask the player. */
    private class Clock(val position: Long, val at: Long, val speed: Float)

    private val url: String = options.getString("url")
    private val loading = PageLoadControl(options.getString("preload") == "metadata")
    private val texture = SurfaceTexture(options.getInt("target"))
    private val surface = Surface(texture)
    private val waiting = AtomicBoolean(false)
    private val matrix = FloatArray(16)
    private val tick = Runnable(::watch)

    @Volatile private var width = 0
    @Volatile private var height = 0
    @Volatile private var clock = Clock(0, 0, 0f)
    @Volatile private var buffered = IntArray(0)
    @Volatile private var released = false

    // Godot's thread's.
    private var taken = 0

    // The main thread's.
    private var player: ExoPlayer? = null
    private var hasPicture = false
    private var seeksTo: Int? = null
    private var said: Map<String, Any> = emptyMap()

    init {
        texture.setOnFrameAvailableListener({
            hasPicture = true
            waiting.set(true)
            onFrame()
        }, handler)
        handler.post { if (!released) start(context) }
    }

    fun play() = onPlayer {
        loading.isShort = false
        it.play()
    }

    fun pause() = onPlayer { it.pause() }

    fun seek(ms: Int) = onPlayer {
        seeksTo = ms
        it.seekTo(ms.toLong())
        readClock(it)
    }

    /** Thousandths. */
    fun set(volume: Int, rate: Int) = onPlayer {
        it.volume = volume / 1000f
        it.playbackParameters = PlaybackParameters(rate / 1000f)
        takeFocus(it)
    }

    fun position(): Int {
        val clock = this.clock
        return (clock.position + (SystemClock.elapsedRealtime() - clock.at) * clock.speed).toInt()
    }

    fun buffered(): IntArray = buffered

    /** Empty when Godot has the newest picture already. */
    fun take(): Map<String, Any> {
        if (released || width == 0 || !waiting.getAndSet(false)) return emptyMap()
        texture.updateTexImage()
        texture.getTransformMatrix(matrix)
        if (taken < FIRST_PICTURES) {
            taken++
            EmulatorSampler.correct()
        }
        return VideoPicture.place(matrix) + mapOf("width" to width, "height" to height)
    }

    /** Main thread. */
    fun pauseBySystem() {
        val player = player?.takeIf { it.playWhenReady } ?: return
        player.pause()
        onEvent(mapOf("what" to "paused"))
    }

    fun release() {
        released = true
        handler.post {
            handler.removeCallbacks(tick)
            player?.release()
            player = null
            surface.release()
            texture.release()
        }
    }

    // On the main thread

    private fun onPlayer(work: (ExoPlayer) -> Unit) {
        handler.post { player?.let(work) }
    }

    private fun start(context: Context) {
        val http = DefaultHttpDataSource.Factory().setAllowCrossProtocolRedirects(true)
        val player = ExoPlayer.Builder(context, DefaultMediaSourceFactory(DefaultDataSource.Factory(context, http)))
            .setLooper(handler.looper)
            .setLoadControl(loading)
            .setHandleAudioBecomingNoisy(true)
            .build()
        this.player = player
        player.addListener(this)
        player.setVideoSurface(surface)
        takeFocus(player)
        load(player, isHls = pathOf(url) in hlsPaths)
        watch()
    }

    private fun load(player: ExoPlayer, isHls: Boolean) {
        val item = MediaItem.Builder().setUri(url)
        if (isHls) item.setMimeType(MimeTypes.APPLICATION_M3U8)
        player.setMediaItem(item.build(), player.currentPosition)
        player.prepare()
    }

    /** A silent video must not stop the music of another app. */
    private fun takeFocus(player: ExoPlayer) {
        val movie = AudioAttributes.Builder().setUsage(C.USAGE_MEDIA).setContentType(C.AUDIO_CONTENT_TYPE_MOVIE).build()
        player.setAudioAttributes(movie, player.volume > 0f)
    }

    private fun readClock(player: ExoPlayer) {
        val speed = if (player.isPlaying) player.playbackParameters.speed else 0f
        clock = Clock(player.currentPosition, SystemClock.elapsedRealtime(), speed)
    }

    /** What the player tells nobody by itself. */
    private fun watch() {
        val player = player ?: return
        readClock(player)
        say(player)
        handler.removeCallbacks(tick)
        handler.postDelayed(tick, WATCH_MS)
    }

    private fun say(player: ExoPlayer) {
        val ready = player.playbackState == Player.STATE_READY || player.playbackState == Player.STATE_ENDED
        val duration = player.duration
        val isLive = player.isCurrentMediaItemLive
        // A sound without pictures never has a size.
        if ((duration == C.TIME_UNSET && !isLive) || (width == 0 && !ready)) return
        val from = if (player.isCurrentMediaItemSeekable) minOf(player.currentPosition, player.bufferedPosition) else 0
        buffered = intArrayOf(from.toInt(), player.bufferedPosition.toInt())
        val state = mapOf(
            "what" to "state",
            "width" to width,
            "height" to height,
            "duration" to if (duration == C.TIME_UNSET) -1 else duration.toInt(),
            "readyState" to if (ready) ENOUGH_DATA else if (hasPicture) CURRENT_DATA else METADATA,
            "dropped" to (player.videoDecoderCounters?.droppedBufferCount ?: 0),
            "buffered" to player.bufferedPosition.toInt() / BUFFER_STEP_MS,
        )
        if (state == said) return
        said = state
        onEvent(state)
    }

    override fun onVideoSizeChanged(size: VideoSize) {
        if (size.width == 0) return
        width = (size.width * size.pixelWidthHeightRatio).roundToInt()
        height = size.height
        player?.let(::say)
    }

    override fun onEvents(player: Player, events: Player.Events) {
        this.player?.let {
            readClock(it)
            say(it)
        }
    }

    override fun onPlaybackStateChanged(state: Int) {
        if (state == Player.STATE_READY || state == Player.STATE_ENDED) {
            seeksTo?.let { onEvent(mapOf("what" to "seeked", "to" to it)) }
            seeksTo = null
        }
        // A seek to the end while it is stopped is no end.
        if (state == Player.STATE_ENDED && player?.playWhenReady == true) {
            player?.pause()
            onEvent(mapOf("what" to "ended"))
        }
    }

    override fun onPlayWhenReadyChanged(playWhenReady: Boolean, reason: Int) {
        val isSystem = reason == Player.PLAY_WHEN_READY_CHANGE_REASON_AUDIO_FOCUS_LOSS ||
            reason == Player.PLAY_WHEN_READY_CHANGE_REASON_AUDIO_BECOMING_NOISY
        if (!playWhenReady && isSystem) onEvent(mapOf("what" to "paused"))
    }

    override fun onPlayerError(error: PlaybackException) {
        val player = player ?: return
        val path = pathOf(url)
        // An address without `.m3u8` says only by its content that it is a list. The next one of this kind opens at once.
        if (error.errorCode == VideoPicture.CONTAINER_UNSUPPORTED && path !in hlsPaths) {
            hlsPaths.add(path)
            return load(player, isHls = true)
        }
        if (said.isEmpty()) hlsPaths.remove(path)
        onEvent(mapOf("what" to "failed", "reason" to VideoPicture.reasonOf(error.errorCode), "error" to "${error.errorCodeName}: ${error.cause ?: error.message}"))
    }

    /** `preload="metadata"` loads a small part until the video plays. The default is more than a feed of videos should keep. */
    private class PageLoadControl(@Volatile var isShort: Boolean) : DefaultLoadControl() {
        override fun shouldContinueLoading(parameters: LoadControl.Parameters): Boolean =
            parameters.bufferedDurationUs < (if (isShort) SHORT_US else LONG_US) && super.shouldContinueLoading(parameters)
    }

    private companion object {
        /** Godot has made the program for the picture by then. */
        const val FIRST_PICTURES = 5
        const val WATCH_MS = 500L
        const val BUFFER_STEP_MS = 1000
        const val SHORT_US = 2_000_000L
        const val LONG_US = 20_000_000L

        // HTMLMediaElement.readyState
        const val METADATA = 1
        const val CURRENT_DATA = 2
        const val ENOUGH_DATA = 4

        /** Host and path of the lists that were found by their content. */
        val hlsPaths: MutableSet<String> = Collections.synchronizedSet(mutableSetOf())

        fun pathOf(url: String): String = Uri.parse(url).run { "$host$path" }
    }
}
