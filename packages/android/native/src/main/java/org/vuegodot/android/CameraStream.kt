package org.vuegodot.android

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Bitmap
import android.graphics.ImageFormat
import android.hardware.camera2.CameraAccessException
import android.hardware.camera2.CameraCaptureSession
import android.hardware.camera2.CameraCharacteristics
import android.hardware.camera2.CameraDevice
import android.hardware.camera2.CameraManager
import android.hardware.camera2.CameraMetadata
import android.hardware.camera2.CaptureRequest
import android.hardware.display.DisplayManager
import android.media.Image
import android.media.ImageReader
import android.os.Handler
import android.util.Range
import android.util.Size
import android.view.Display
import java.io.ByteArrayOutputStream
import java.nio.ByteBuffer
import org.json.JSONObject

/**
 * The pictures of one camera, upright, for Godot to take one by one.
 *
 * Everything runs on the thread of [handler], except [take] and [grey], which
 * Godot's thread calls. The next picture is made only after Godot took the last
 * one, so an app that is slow gets fewer pictures and not old ones.
 */
@SuppressLint("MissingPermission") // JavaScript asks before it opens; a refusal later is a SecurityException.
internal class CameraStream(
    val id: Int,
    private val context: Context,
    private val handler: Handler,
    private val wanted: JSONObject,
    private val onFrame: () -> Unit,
    private val onEvent: (Map<String, Any>) -> Unit,
) {
    private class Source(val id: String, val front: Boolean, val about: CameraCharacteristics)

    private var device: CameraDevice? = null
    private var reader: ImageReader? = null
    private var front = false
    private var sensor = 0
    private var otherFacing = false
    private var opened = false
    /** Two pictures in turn: Godot copies one while the camera thread fills the other. */
    private val pictures = arrayOfNulls<CameraPicture>(2)
    private var next = 0
    private var newest: CameraPicture? = null
    private var planes = Array(3) { ByteArray(0) }

    @Volatile private var ended = false
    /** Waits for Godot's thread. */
    @Volatile private var waiting: CameraPicture? = null
    /** Godot's thread took it, and only that thread reads it. */
    private var taken: CameraPicture? = null

    fun open() {
        handler.post { orEnd(::start) }
    }

    /** End it from outside; [reason] "stopped" is the app's own wish. */
    fun close(reason: String) {
        handler.post { end(reason) }
    }

    fun take(): CameraPicture? {
        val picture = waiting ?: return null
        taken = picture
        waiting = null
        return picture
    }

    fun grey(columns: Int, rows: Int): ByteArray = taken?.takeUnless { ended }?.grey(columns, rows) ?: ByteArray(0)

    /** Always answers; without a picture the bytes are empty. */
    fun jpeg(long: Int, short: Int, quality: Int, reply: (Map<String, Any>) -> Unit) {
        handler.post {
            val picture = newest
            if (ended || picture == null) return@post reply(NO_JPEG)
            try {
                val (width, height) = picture.fit(long, short)
                reply(mapOf("jpeg" to compress(picture, width, height, quality), "width" to width, "height" to height))
            } catch (error: Exception) {
                reply(NO_JPEG + ("error" to error.toString()))
            }
        }
    }

    /** Android throws in the middle when the camera or the permission goes away. */
    private fun orEnd(work: () -> Unit) {
        if (ended) return
        try {
            work()
        } catch (error: CameraAccessException) {
            end(if (error.reason in IN_USE) "in-use" else "failed", error.toString())
        } catch (error: SecurityException) {
            end("refused", error.toString())
        } catch (error: Exception) {
            end("failed", error.toString())
        }
    }

    private fun start() {
        val manager = context.getSystemService(Context.CAMERA_SERVICE) as CameraManager
        val sources = manager.cameraIdList.mapNotNull { id ->
            val about = manager.getCameraCharacteristics(id)
            val facing = about[CameraCharacteristics.LENS_FACING]
            val usual = CameraMetadata.REQUEST_AVAILABLE_CAPABILITIES_BACKWARD_COMPATIBLE
            // Leaves out depth cameras and the like.
            if (about[CameraCharacteristics.REQUEST_AVAILABLE_CAPABILITIES]?.contains(usual) != true) return@mapNotNull null
            // A USB camera has no direction and counts as one that looks away.
            Source(id, facing == CameraMetadata.LENS_FACING_FRONT, about)
        }
        val source = sources.firstOrNull { it.front == (wanted.getString("facing") == "user") } ?: sources.firstOrNull() ?: return end("no-camera")
        front = source.front
        sensor = source.about[CameraCharacteristics.SENSOR_ORIENTATION] ?: 0
        otherFacing = sources.any { it.front != front }
        val sizes = source.about[CameraCharacteristics.SCALER_STREAM_CONFIGURATION_MAP]?.getOutputSizes(ImageFormat.YUV_420_888).orEmpty().toList()
        val size: Size = CameraPicture.chooseSize(sizes, wanted.getInt("width"), wanted.getInt("height")) { it.width to it.height }
            ?: return end("failed", "The camera has no picture size.")
        val images = ImageReader.newInstance(size.width, size.height, ImageFormat.YUV_420_888, 2)
        reader = images
        images.setOnImageAvailableListener({ orEnd { newImage(it) } }, handler)
        manager.openCamera(source.id, deviceEvents(source, images), handler)
    }

    private fun deviceEvents(source: Source, images: ImageReader) = object : CameraDevice.StateCallback() {
        override fun onOpened(camera: CameraDevice) {
            if (ended) return camera.close()
            device = camera
            orEnd { startSession(camera, source, images) }
        }

        /** Another app with more right to it took the camera. */
        override fun onDisconnected(camera: CameraDevice) {
            device = camera
            end("in-use")
        }

        override fun onError(camera: CameraDevice, error: Int) {
            device = camera
            end(if (error == ERROR_CAMERA_IN_USE || error == ERROR_MAX_CAMERAS_IN_USE) "in-use" else "failed", "The camera gave the error $error.")
        }
    }

    @Suppress("DEPRECATION") // The newer call needs Android 9.
    private fun startSession(camera: CameraDevice, source: Source, images: ImageReader) {
        val request = camera.createCaptureRequest(CameraDevice.TEMPLATE_PREVIEW).apply {
            addTarget(images.surface)
            val focus = source.about[CameraCharacteristics.CONTROL_AF_AVAILABLE_MODES]
            if (focus?.contains(CameraMetadata.CONTROL_AF_MODE_CONTINUOUS_VIDEO) == true) {
                set(CaptureRequest.CONTROL_AF_MODE, CameraMetadata.CONTROL_AF_MODE_CONTINUOUS_VIDEO)
            }
            // At most 30 pictures a second, and fewer in the dark.
            val rates: Array<Range<Int>>? = source.about[CameraCharacteristics.CONTROL_AE_AVAILABLE_TARGET_FPS_RANGES]
            rates?.filter { it.upper == 30 }?.minByOrNull { it.lower }?.let { set(CaptureRequest.CONTROL_AE_TARGET_FPS_RANGE, it) }
        }.build()
        camera.createCaptureSession(
            listOf(images.surface),
            object : CameraCaptureSession.StateCallback() {
                override fun onConfigured(session: CameraCaptureSession) = orEnd { session.setRepeatingRequest(request, null, handler) }
                override fun onConfigureFailed(session: CameraCaptureSession) = end("failed", "The camera refused the picture size.")
            },
            handler,
        )
    }

    private fun newImage(images: ImageReader) {
        val image = images.acquireLatestImage() ?: return
        image.use { if (waiting == null) convert(it) }
    }

    private fun convert(image: Image) {
        val display = (context.getSystemService(Context.DISPLAY_SERVICE) as DisplayManager).getDisplay(Display.DEFAULT_DISPLAY)
        val rotation = CameraPicture.rotation(sensor, (display?.rotation ?: 0) * 90, front)
        val turned = rotation % 180 != 0
        val width = if (turned) image.height else image.width
        val height = if (turned) image.width else image.height
        val picture = pictures[next]?.takeIf { it.width == width && it.height == height } ?: CameraPicture(width, height).also { pictures[next] = it }
        next = 1 - next
        image.planes.forEachIndexed { index, plane ->
            val buffer = plane.buffer
            if (planes[index].size < buffer.remaining()) planes[index] = ByteArray(buffer.remaining())
            buffer.get(planes[index], 0, buffer.remaining())
        }
        val (light, blue) = image.planes
        YuvPicture(image.width, image.height, planes[0], light.rowStride, planes[1], planes[2], blue.rowStride, blue.pixelStride).into(picture, rotation)
        newest = picture
        if (!opened) {
            opened = true
            onEvent(mapOf("id" to id, "state" to "opened", "facing" to if (front) "user" else "environment", "hasOtherFacing" to otherFacing))
        }
        waiting = picture
        onFrame()
    }

    private fun compress(picture: CameraPicture, width: Int, height: Int, quality: Int): ByteArray {
        val full = Bitmap.createBitmap(picture.width, picture.height, Bitmap.Config.ARGB_8888)
        full.copyPixelsFromBuffer(ByteBuffer.wrap(picture.rgba))
        // Gives the same bitmap when the size is the same.
        val scaled = Bitmap.createScaledBitmap(full, width, height, true)
        return ByteArrayOutputStream().also { scaled.compress(Bitmap.CompressFormat.JPEG, quality, it) }.toByteArray().also {
            scaled.recycle()
            full.recycle()
        }
    }

    private fun end(reason: String, error: String = "") {
        if (ended) return
        ended = true
        device?.close()
        reader?.close()
        device = null
        reader = null
        newest = null
        waiting = null
        pictures.fill(null)
        planes = Array(3) { ByteArray(0) }
        onEvent(mapOf("id" to id, "state" to "ended", "reason" to reason, "error" to error))
    }

    companion object {
        val NO_JPEG = mapOf<String, Any>("jpeg" to ByteArray(0), "error" to "The camera has ended.")
        private val IN_USE = setOf(CameraAccessException.CAMERA_IN_USE, CameraAccessException.MAX_CAMERAS_IN_USE)
    }
}
