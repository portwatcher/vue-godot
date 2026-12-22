package org.vuegodot.android

import android.content.ActivityNotFoundException
import android.content.ClipData
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.DocumentsContract
import android.provider.MediaStore
import android.provider.OpenableColumns
import android.webkit.MimeTypeMap
import androidx.activity.ComponentActivity
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContract
import androidx.activity.result.contract.ActivityResultContracts
import androidx.annotation.RequiresApi
import androidx.core.content.FileProvider
import java.io.File
import java.io.IOException
import java.io.InputStream
import java.util.concurrent.Executor
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import org.json.JSONObject

/**
 * Files between the app and the phone: pick, save, share. No permission is
 * needed, the user chooses in system screens.
 *
 * Picked files are copied into the app's cache folder off the main thread, so
 * a large file never goes through JavaScript. The copies live until the next
 * start of the app. One request at a time; when Android ends the process
 * behind a system screen, the answer has no receiver and is ignored.
 */
internal class FileExchange(
    private val activity: ComponentActivity,
    private val worker: Executor,
    private val reply: (Map<String, Any>) -> Unit,
) {
    private class Failure(val reason: String, message: String) : IOException(message)

    private class Pick(val id: Int, val accept: AcceptFilter, val maxBytes: Long)

    private class Save(val id: Int, val source: File)

    private val app: Context = activity.applicationContext
    private val folder = File(app.cacheDir, "vuegodot_files")
    private var pick: Pick? = null
    private var save: Save? = null
    private var share = 0

    private val registry = activity.activityResultRegistry
    private val onePhoto = registry.register("vuegodot.photo", ActivityResultContracts.PickVisualMedia()) { onPicked(listOfNotNull(it)) }
    private val photos = registry.register("vuegodot.photos", ActivityResultContracts.PickMultipleVisualMedia()) { onPicked(it) }
    private val oneDocument = registry.register("vuegodot.document", ActivityResultContracts.OpenDocument()) { onPicked(listOfNotNull(it)) }
    private val documents = registry.register("vuegodot.documents", ActivityResultContracts.OpenMultipleDocuments()) { onPicked(it) }
    private val saveDialog = registry.register("vuegodot.save", CreateDocument()) { onSaveTarget(it) }
    private val shareSheet = registry.register("vuegodot.share", ActivityResultContracts.StartActivityForResult()) {
        if (share != 0) reply(mapOf("id" to share, "ok" to true))
        share = 0
    }

    init {
        if (cleaned.compareAndSet(false, true)) worker.execute { folder.deleteRecursively() }
    }

    /** `{ accept, multiple, maxBytes, source }` */
    fun pick(id: Int, options: JSONObject) = attempt(id, { pick = null }) {
        val accept = AcceptFilter(options.optString("accept")) { MimeTypeMap.getSingleton().getMimeTypeFromExtension(it) }
        val multiple = options.optBoolean("multiple")
        val source = options.optString("source")
        pick = Pick(id, accept, options.optLong("maxBytes"))
        if (source == "photos" || (source != "documents" && accept.isVisualMedia)) {
            val request = PickVisualMediaRequest(visualMediaType(accept))
            if (multiple) photos.launch(request) else onePhoto.launch(request)
        } else {
            val types = accept.mimeTypes.toTypedArray()
            if (multiple) documents.launch(types) else oneDocument.launch(types)
        }
    }

    private fun visualMediaType(accept: AcceptFilter): ActivityResultContracts.PickVisualMedia.VisualMediaType {
        val types = accept.mimeTypes
        return when {
            !accept.isVisualMedia -> ActivityResultContracts.PickVisualMedia.ImageAndVideo
            types.size == 1 && !types[0].endsWith("/*") -> ActivityResultContracts.PickVisualMedia.SingleMimeType(types[0])
            types.all { it.startsWith("image/") } -> ActivityResultContracts.PickVisualMedia.ImageOnly
            types.all { it.startsWith("video/") } -> ActivityResultContracts.PickVisualMedia.VideoOnly
            else -> ActivityResultContracts.PickVisualMedia.ImageAndVideo
        }
    }

    private fun onPicked(uris: List<Uri>) {
        val request = pick ?: return
        pick = null
        background(request.id) { mapOf("files" to uris.map { copyPicked(it, request) }) }
    }

    private fun copyPicked(uri: Uri, request: Pick): Map<String, Any> {
        var name = ""
        var size = -1L
        var modified = 0L
        app.contentResolver.query(uri, null, null, null, null)?.use { row ->
            if (row.moveToFirst()) {
                row.getColumnIndex(OpenableColumns.DISPLAY_NAME).takeIf { it >= 0 }?.let { name = row.getString(it).orEmpty() }
                row.getColumnIndex(OpenableColumns.SIZE).takeIf { it >= 0 && !row.isNull(it) }?.let { size = row.getLong(it) }
                row.getColumnIndex(DocumentsContract.Document.COLUMN_LAST_MODIFIED).takeIf { it >= 0 }?.let { modified = row.getLong(it) }
            }
        }
        name = AcceptFilter.safeFileName(name)
        val type = app.contentResolver.getType(uri).orEmpty()
        if (!request.accept.matches(name, type)) throw Failure("wrong-type", "\"$name\" is not a type that the app takes.")
        if (request.maxBytes in 1..<size) throw tooLarge(name, request.maxBytes)
        val target = File(File(folder, "${System.currentTimeMillis()}-${counter.incrementAndGet()}").apply { mkdirs() }, name)
        try {
            val input = app.contentResolver.openInputStream(uri) ?: throw Failure("unreadable", "\"$name\" cannot be opened.")
            input.use { copyLimited(it, target, request.maxBytes, name) }
        } catch (error: Exception) {
            target.parentFile?.deleteRecursively()
            throw error
        }
        return mapOf(
            "name" to name,
            "mime" to AcceptFilter.webType(type),
            "size" to target.length(),
            "lastModified" to if (modified > 0) modified else System.currentTimeMillis(),
            "path" to target.path,
        )
    }

    private fun copyLimited(input: InputStream, target: File, maxBytes: Long, name: String) = target.outputStream().use { output ->
        val buffer = ByteArray(64 * 1024)
        var total = 0L
        while (true) {
            val count = input.read(buffer)
            if (count < 0) break
            total += count
            // The size that the other app gave can be missing or wrong.
            if (maxBytes in 1..<total) throw tooLarge(name, maxBytes)
            output.write(buffer, 0, count)
        }
    }

    private fun tooLarge(name: String, maxBytes: Long) = Failure("too-large", "\"$name\" is larger than $maxBytes bytes.")

    /** `{ path, name, type, ask }`: into Downloads, or where the user chooses. */
    fun save(id: Int, options: JSONObject) = attempt(id, { save = null }) {
        val source = File(options.getString("path"))
        val name = AcceptFilter.safeFileName(options.getString("name"))
        val type = AcceptFilter.typeToSave(name, options.optString("type"), ::systemTypeOf)
        if (!source.canRead()) throw Failure("unreadable", "The file to save cannot be read.")
        if (options.optBoolean("ask") || Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
            save = Save(id, source)
            saveDialog.launch(name to type)
        } else {
            background(id) { mapOf("saved" to true, "location" to saveToDownloads(source, name, type)) }
        }
    }

    @RequiresApi(Build.VERSION_CODES.Q)
    private fun saveToDownloads(source: File, name: String, type: String): String {
        val resolver = app.contentResolver
        val values = ContentValues().apply {
            put(MediaStore.MediaColumns.DISPLAY_NAME, name)
            put(MediaStore.MediaColumns.MIME_TYPE, type)
            put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS)
            put(MediaStore.MediaColumns.IS_PENDING, 1)
        }
        val uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values) ?: throw IOException("Downloads is not available.")
        try {
            write(source, uri)
            resolver.update(uri, ContentValues().apply { put(MediaStore.MediaColumns.IS_PENDING, 0) }, null, null)
        } catch (error: Exception) {
            resolver.delete(uri, null, null)
            throw error
        }
        return "${Environment.DIRECTORY_DOWNLOADS}/${displayName(uri) ?: name}"
    }

    private fun onSaveTarget(target: Uri?) {
        val request = save ?: return
        save = null
        if (target == null) return reply(mapOf("id" to request.id, "ok" to true, "saved" to false))
        background(request.id) {
            write(request.source, target)
            mapOf("saved" to true, "location" to displayName(target).orEmpty())
        }
    }

    private fun write(source: File, target: Uri) {
        // "w" alone can keep the end of a larger file that the user replaces.
        val output = app.contentResolver.openOutputStream(target, "wt") ?: throw IOException("The new file cannot be opened.")
        output.use { out -> source.inputStream().use { it.copyTo(out) } }
    }

    private fun displayName(uri: Uri): String? =
        app.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { if (it.moveToFirst()) it.getString(0) else null }

    /** `{ title, text, files }`; answers when the share sheet is closed. */
    fun share(id: Int, options: JSONObject) = attempt(id, { share = 0 }) {
        val title = options.optString("title")
        val text = options.optString("text")
        val paths = options.optJSONArray("files")
        val files = List(paths?.length() ?: 0) { File(paths!!.getString(it)) }
        val uris = files.map { file ->
            if (!file.canRead()) throw Failure("unreadable", "\"${file.name}\" cannot be read.")
            FileProvider.getUriForFile(app, "${app.packageName}.vuegodot.files", file)
        }
        val send = Intent(if (uris.size > 1) Intent.ACTION_SEND_MULTIPLE else Intent.ACTION_SEND)
        send.type = if (uris.isEmpty()) "text/plain" else AcceptFilter.commonType(files.map { typeOf(it.name) })
        if (title.isNotEmpty()) send.putExtra(Intent.EXTRA_SUBJECT, title).putExtra(Intent.EXTRA_TITLE, title)
        if (text.isNotEmpty()) send.putExtra(Intent.EXTRA_TEXT, text)
        if (uris.isNotEmpty()) {
            if (uris.size > 1) send.putParcelableArrayListExtra(Intent.EXTRA_STREAM, ArrayList(uris)) else send.putExtra(Intent.EXTRA_STREAM, uris[0])
            send.clipData = ClipData.newRawUri(null, uris[0]).apply { uris.drop(1).forEach { addItem(ClipData.Item(it)) } }
            send.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
        share = id
        shareSheet.launch(Intent.createChooser(send, title.ifEmpty { null }))
    }

    private fun typeOf(name: String) = AcceptFilter.typeToSave(name, "", ::systemTypeOf)

    private fun systemTypeOf(extension: String): String? = MimeTypeMap.getSingleton().getMimeTypeFromExtension(extension)

    private fun attempt(id: Int, reset: () -> Unit, action: () -> Unit) {
        try {
            action()
        } catch (error: Exception) {
            reset()
            fail(id, error)
        }
    }

    private fun background(id: Int, action: () -> Map<String, Any>) = worker.execute {
        try {
            reply(action() + mapOf("id" to id, "ok" to true))
        } catch (error: Exception) {
            fail(id, error)
        }
    }

    private fun fail(id: Int, error: Exception) = reply(
        mapOf(
            "id" to id,
            "ok" to false,
            "reason" to when (error) {
                is Failure -> error.reason
                is ActivityNotFoundException -> "no-app"
                else -> "failed"
            },
            "error" to (error.message ?: error.javaClass.simpleName),
        ),
    )

    private class CreateDocument : ActivityResultContract<Pair<String, String>, Uri?>() {
        override fun createIntent(context: Context, input: Pair<String, String>): Intent =
            Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType(input.second).putExtra(Intent.EXTRA_TITLE, input.first)

        override fun parseResult(resultCode: Int, intent: Intent?): Uri? = intent?.data
    }

    private companion object {
        val cleaned = AtomicBoolean()
        val counter = AtomicInteger()
    }
}
