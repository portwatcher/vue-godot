package org.vuegodot.android

import android.app.DownloadManager
import android.content.Context
import android.net.Uri
import java.io.File
import java.io.IOException
import java.util.UUID
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import org.json.JSONObject

/**
 * Files that Android's own download service loads. It goes on when the app is
 * in the background or gone, and waits while there is no network.
 *
 * The service writes only into the shared storage, so a complete file moves
 * from there to its place. The preferences keep the number of each download,
 * so that a new start of the app finds it again.
 */
internal class Downloads(
    private val context: Context,
    private val progress: (Map<String, Any>) -> Unit,
    private val reply: (Map<String, Any>) -> Unit,
) {
    private class Running(val id: Int, val number: Long, val key: String, val target: File)

    private class State(val status: Int, val reason: Int, val received: Long, val total: Long)

    private val manager = context.getSystemService(DownloadManager::class.java)
    private val numbers = context.getSharedPreferences("vuegodot_downloads", Context.MODE_PRIVATE)
    private val worker = Executors.newSingleThreadScheduledExecutor { Thread(it, "vuegodot-downloads").apply { isDaemon = true } }
    private val running = mutableListOf<Running>()
    private var polls = false

    /** `{ url, key, path, title }` */
    fun start(id: Int, options: JSONObject) = worker.execute {
        try {
            val key = options.getString("key")
            running += Running(id, find(key) ?: enqueue(key, options), key, File(options.getString("path")))
            if (!polls) poll()
        } catch (error: Exception) {
            fail(id, "storage", error.message ?: error.toString())
        }
    }

    fun cancel(id: Int) = worker.execute {
        val download = running.find { it.id == id } ?: return@execute
        running -= download
        if (running.none { it.number == download.number }) forget(download)
    }

    private fun find(key: String): Long? {
        val number = numbers.getLong(key, 0)
        val status = if (number == 0L) null else read(number)?.status
        if (status != null && (status != DownloadManager.STATUS_FAILED) && (status != DownloadManager.STATUS_SUCCESSFUL || staged(key).exists())) return number
        if (number != 0L) manager.remove(number)
        return null
    }

    private fun enqueue(key: String, options: JSONObject): Long {
        val file = staged(key)
        file.delete()
        val request = DownloadManager.Request(Uri.parse(options.getString("url")))
            .setTitle(options.getString("title"))
            .setDestinationUri(Uri.fromFile(file))
            .setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE)
        return manager.enqueue(request).also { numbers.edit().putLong(key, it).apply() }
    }

    private fun staged(key: String): File {
        val folder = context.getExternalFilesDir("vuegodot_downloads") ?: throw IOException("The shared storage is not there.")
        return File(folder, UUID.nameUUIDFromBytes(key.toByteArray()).toString())
    }

    private fun read(number: Long): State? = manager.query(DownloadManager.Query().setFilterById(number))?.use { row ->
        if (!row.moveToFirst()) return null
        fun value(column: String) = row.getLong(row.getColumnIndexOrThrow(column))
        State(
            value(DownloadManager.COLUMN_STATUS).toInt(), value(DownloadManager.COLUMN_REASON).toInt(),
            value(DownloadManager.COLUMN_BYTES_DOWNLOADED_SO_FAR), value(DownloadManager.COLUMN_TOTAL_SIZE_BYTES),
        )
    }

    private fun poll() {
        val moving = mutableListOf<Map<String, Any>>()
        for ((number, downloads) in running.groupBy { it.number }) {
            val state = read(number)
            when (state?.status) {
                DownloadManager.STATUS_SUCCESSFUL -> finish(downloads)
                DownloadManager.STATUS_FAILED, null -> {
                    running -= downloads.toSet()
                    forget(downloads[0])
                    downloads.forEach { fail(it.id, reasonOf(state?.reason ?: 0), "The download ended (${state?.reason ?: "removed"}).") }
                }
                else -> downloads.forEach { moving += mapOf("id" to it.id, "received" to state.received, "total" to maxOf(0L, state.total)) }
            }
        }
        if (moving.isNotEmpty()) progress(mapOf("items" to moving))
        polls = running.isNotEmpty()
        if (polls) worker.schedule(Runnable { poll() }, POLL_MS, TimeUnit.MILLISECONDS)
    }

    private fun finish(downloads: List<Running>) {
        running -= downloads.toSet()
        for (download in downloads) {
            val draft = File("${download.target.path}.part")
            try {
                staged(download.key).copyTo(draft, overwrite = true)
                if (!draft.renameTo(download.target)) throw IOException("The file cannot be moved to its place.")
                reply(mapOf("id" to download.id, "ok" to true))
            } catch (error: Exception) {
                draft.delete()
                fail(download.id, "storage", error.message ?: error.toString())
            }
        }
        forget(downloads[0])
    }

    /** Removes the file of the service too. */
    private fun forget(download: Running) {
        manager.remove(download.number)
        numbers.edit().remove(download.key).apply()
    }

    private fun fail(id: Int, reason: String, message: String) =
        reply(mapOf("id" to id, "ok" to false, "reason" to reason, "error" to message))

    companion object {
        private const val POLL_MS = 500L

        fun reasonOf(code: Int): String = when (code) {
            in 400..599, DownloadManager.ERROR_UNHANDLED_HTTP_CODE, DownloadManager.ERROR_TOO_MANY_REDIRECTS -> "http"
            DownloadManager.ERROR_INSUFFICIENT_SPACE, DownloadManager.ERROR_FILE_ERROR, DownloadManager.ERROR_DEVICE_NOT_FOUND -> "storage"
            else -> "network"
        }
    }
}
