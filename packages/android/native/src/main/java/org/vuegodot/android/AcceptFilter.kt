package org.vuegodot.android

/**
 * The `accept` list of an HTML file input: MIME types, `image` wildcards and
 * file name extensions, separated by commas.
 */
class AcceptFilter(accept: String, typeOfExtension: (String) -> String?) {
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
            entry.startsWith('.') -> name.lowercase().endsWith(entry)
            entry.endsWith("/*") -> type.lowercase().startsWith(entry.dropLast(1))
            else -> type.lowercase() == entry
        }
    }

    companion object {
        const val ANY = "*/*"

        /** A name from another app as a plain file name: no folders, no control characters, not too long. */
        fun safeFileName(name: String): String {
            val plain = name.substringAfterLast('/').substringAfterLast('\\')
                .filter { it >= ' ' && it !in ":*?\"<>|" }.trim().trimStart('.')
            if (plain.isEmpty()) return "file"
            if (plain.length <= MAX_NAME) return plain
            val extension = plain.substringAfterLast('.', "").take(16)
            return if (extension.isEmpty()) plain.take(MAX_NAME) else plain.take(MAX_NAME - extension.length - 1) + "." + extension
        }

        /** One type for several files, as ACTION_SEND wants it. */
        fun commonType(types: List<String>): String = when {
            types.isEmpty() -> ANY
            types.distinct().size == 1 -> types[0]
            types.map { it.substringBefore('/') }.distinct().size == 1 -> types[0].substringBefore('/') + "/*"
            else -> ANY
        }

        private const val MAX_NAME = 120
    }
}
