package org.vuegodot.android

import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileOutputStream
import java.security.GeneralSecurityException
import java.security.MessageDigest
import java.security.UnrecoverableKeyException
import javax.crypto.Cipher
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/** Where the encryption keys live: the Android Keystore, or a fake in unit tests. */
interface KeySource {
    /** The id of the key to encrypt with, or null when there is none. */
    fun currentId(): String?
    /** Create a key and return its id. */
    fun create(): String
    /**
     * The key, or null when it is gone for ever. Throws when it cannot be read now:
     * the Keystore may give it again later.
     */
    fun find(id: String): SecretKey?
    fun delete(id: String)
}

/** [reason] is a failure reason of the JavaScript SecureStorageError. */
class SecureStoreException(val reason: String, message: String, cause: Throwable? = null) :
    Exception(message, cause)

/**
 * Small secrets, one AES-256-GCM file per item.
 *
 * The key never leaves the [KeySource]. Every file names the key it needs, so
 * a file whose key is gone (the Keystore was cleared, or the file was copied
 * to another phone) reads as `key-lost` and not as damaged data. The store
 * and item names are authenticated, so files cannot be swapped.
 *
 * File: "VGS1", id length, key id, nonce length, nonce, ciphertext and tag.
 */
class SecureStore(private val directory: File, private val keys: KeySource) {
    fun read(store: String, item: String): String? {
        val file = fileOf(store, item)
        if (!file.exists()) return null
        val bytes = file.readBytes()
        val parsed = parse(bytes)
        val key = keys.find(parsed.keyId)
            ?: throw SecureStoreException("key-lost", "The key that encrypted this item no longer exists on this device.")
        return try {
            val cipher = Cipher.getInstance(TRANSFORMATION)
            cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(TAG_BITS, parsed.nonce))
            cipher.updateAAD(nameOf(store, item))
            String(cipher.doFinal(bytes, parsed.dataOffset, bytes.size - parsed.dataOffset), Charsets.UTF_8)
        } catch (error: javax.crypto.AEADBadTagException) {
            throw SecureStoreException("failed", "The stored item is damaged.", error)
        }
    }

    fun write(store: String, item: String, value: String) {
        // A current key that is gone is replaced; items it encrypted read as
        // key-lost. One that cannot be read now stays: other items need it.
        val id = keys.currentId()
        var gone = false
        val usable = try {
            id?.let(keys::find).also { gone = it == null }
        } catch (_: UnrecoverableKeyException) {
            null
        }
        val keyId: String
        val key: SecretKey
        if (id != null && usable != null) {
            keyId = id
            key = usable
        } else {
            if (gone) id?.let(keys::delete)
            keyId = keys.create()
            key = keys.find(keyId) ?: throw SecureStoreException("failed", "The new key cannot be used.")
        }
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.ENCRYPT_MODE, key)
        cipher.updateAAD(nameOf(store, item))
        val data = cipher.doFinal(value.toByteArray(Charsets.UTF_8))
        val idBytes = keyId.toByteArray(Charsets.US_ASCII)
        val out = ByteArrayOutputStream()
        out.write(MAGIC)
        out.write(idBytes.size)
        out.write(idBytes)
        out.write(cipher.iv.size)
        out.write(cipher.iv)
        out.write(data)
        replaceFile(fileOf(store, item), out.toByteArray())
    }

    fun remove(store: String, item: String) {
        val file = fileOf(store, item)
        if (file.exists() && !file.delete()) throw SecureStoreException("failed", "The item file cannot be deleted.")
    }

    private class Parsed(val keyId: String, val nonce: ByteArray, val dataOffset: Int)

    private fun parse(bytes: ByteArray): Parsed {
        try {
            require(bytes.copyOf(MAGIC.size).contentEquals(MAGIC))
            var at = MAGIC.size
            val idSize = bytes[at++].toInt()
            val id = String(bytes.copyOfRange(at, at + idSize), Charsets.US_ASCII)
            at += idSize
            val nonceSize = bytes[at++].toInt()
            val nonce = bytes.copyOfRange(at, at + nonceSize)
            at += nonceSize
            require(bytes.size >= at + TAG_BITS / 8)
            return Parsed(id, nonce, at)
        } catch (error: RuntimeException) {
            throw SecureStoreException("failed", "The stored item is damaged.", error)
        }
    }

    /** The old value stays readable until the new one is completely on disk. */
    private fun replaceFile(file: File, bytes: ByteArray) {
        directory.mkdirs()
        val staging = File(directory, "${file.name}.new")
        FileOutputStream(staging).use {
            it.write(bytes)
            it.fd.sync()
        }
        if (!staging.renameTo(file)) {
            staging.delete()
            throw SecureStoreException("failed", "The item file cannot be written.")
        }
    }

    private fun nameOf(store: String, item: String) = "$store\u0000$item".toByteArray(Charsets.UTF_8)

    internal fun fileOf(store: String, item: String): File {
        val hash = MessageDigest.getInstance("SHA-256").digest(nameOf(store, item))
        return File(directory, hash.joinToString("") { "%02x".format(it) })
    }

    companion object {
        private val MAGIC = "VGS1".toByteArray(Charsets.US_ASCII)
        private const val TRANSFORMATION = "AES/GCM/NoPadding"
        private const val TAG_BITS = 128

        /** The failure reason of any exception a request throws. */
        fun reasonOf(error: Throwable): String = when {
            error is SecureStoreException -> error.reason
            error is GeneralSecurityException && error.javaClass.simpleName == "UserNotAuthenticatedException" -> "locked"
            else -> "failed"
        }
    }
}
