package org.vuegodot.android

/**
 * The `accept` list of an HTML file input: MIME types, `image` wildcards and
 * file name extensions, separated by commas.
 */
class AcceptFilter(accept: String, private val typeOfExtension: (String) -> String?) {
    private val entries = accept.split(',').map { it.trim().lowercase() }.filter { it.isNotEmpty() }

    /** The types to ask the system for. An extension Android does not know needs every type. */
    val mimeTypes: List<String> = entries
        .map { if (it.startsWith('.')) typeOfExtension(it.drop(1)) ?: ANY else it }
        .let { if (it.isEmpty() || ANY in it) listOf(ANY) else it.distinct() }

    /** Only pictures and videos: the photo picker can answer. */
    val isVisualMedia: Boolean = entries.isNotEmpty() &&
        mimeTypes.all { it.startsWith("image/") || it.startsWith("video/") }

    fun matches(name: String, type: String): Boolean = entries.isEmpty() || entries.any { entry ->
        when {
            entry == ANY -> true
            // The picker asked for the type, so a file of it may have any name.
            entry.startsWith('.') -> name.lowercase().endsWith(entry) || (type != UNKNOWN && type.lowercase() == typeOfExtension(entry.drop(1)))
            entry.endsWith("/*") -> type.lowercase().startsWith(entry.dropLast(1))
            else -> type.lowercase() == entry
        }
    }

    companion object {
        const val ANY = "*/*"
        private const val UNKNOWN = "application/octet-stream"

        /** A name from another app as a plain file name: no folders, no control characters, not too long. */
        fun safeFileName(name: String): String {
            val plain = name.substringAfterLast('/').substringAfterLast('\\')
                .filter { it >= ' ' && it !in ":*?\"<>|" }.trim().trimStart('.')
            if (plain.isEmpty()) return "file"
            if (plain.toByteArray().size <= MAX_BYTES) return plain
            val extension = plain.substringAfterLast('.', "").takeIf { it.isNotEmpty() && it.length <= 16 }?.let { ".$it" }.orEmpty()
            return startOf(plain, MAX_BYTES - extension.toByteArray().size) + extension
        }

        /** The first whole characters of [text] that fit into [bytes] of UTF-8. */
        private fun startOf(text: String, bytes: Int): String {
            var end = 0
            var used = 0
            while (end < text.length) {
                val next = text.offsetByCodePoints(end, 1)
                used += text.substring(end, next).toByteArray().size
                if (used > bytes) break
                end = next
            }
            return text.substring(0, end)
        }

        /**
         * The type of a picked file for the app. Android has types that are not
         * registered, such as `x-world/x-vrml`; servers refuse them. A browser
         * gives an empty type for a file that it does not know.
         */
        fun webType(type: String): String = type.takeIf { it.substringBefore('/').lowercase() in REGISTERED }.orEmpty()

        /**
         * The type to save a file with. Android keeps the extension of a second
         * file with the same name only when the type is the one that it has for
         * the extension: "a (1).vrm", else "a.vrm (1)".
         */
        fun typeToSave(name: String, type: String, typeOfExtension: (String) -> String?): String {
            val extension = name.substringAfterLast('.', "").lowercase()
            return if (extension.isEmpty()) type.ifEmpty { UNKNOWN } else typeOfExtension(extension) ?: UNKNOWN
        }

        /** The top-level types that IANA lists. */
        private val REGISTERED = setOf(
            "application", "audio", "example", "font", "haptics", "image", "message", "model", "multipart", "text", "video",
        )

        /** One type for several files, as ACTION_SEND wants it. */
        fun commonType(types: List<String>): String = when {
            types.isEmpty() -> ANY
            types.distinct().size == 1 -> types[0]
            types.map { it.substringBefore('/') }.distinct().size == 1 -> types[0].substringBefore('/') + "/*"
            else -> ANY
        }

        /** File systems allow 255. */
        private const val MAX_BYTES = 200
    }
}
