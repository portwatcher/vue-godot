package org.vuegodot.android

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyPermanentlyInvalidatedException
import android.security.keystore.KeyProperties
import java.security.KeyStore
import java.security.UnrecoverableKeyException
import java.util.UUID
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey

/** AES-256 keys in the Android Keystore. They cannot be exported or backed up. */
internal class KeystoreKeySource : KeySource {
    private val store: KeyStore by lazy { KeyStore.getInstance(PROVIDER).apply { load(null) } }

    override fun currentId(): String? =
        store.aliases().asSequence()
            .filter { it.startsWith(PREFIX) }
            .maxByOrNull { store.getCreationDate(it)?.time ?: 0L }
            ?.removePrefix(PREFIX)

    override fun create(): String {
        val id = UUID.randomUUID().toString()
        val spec = KeyGenParameterSpec.Builder(
            PREFIX + id,
            KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
        )
            .setKeySize(256)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .build()
        KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, PROVIDER).run {
            init(spec)
            generateKey()
        }
        return id
    }

    override fun find(id: String): SecretKey? {
        return try {
            val key = store.getKey(PREFIX + id, null) as? SecretKey ?: return null
            // Only using the key shows that Android invalidated it.
            Cipher.getInstance("AES/GCM/NoPadding").init(Cipher.ENCRYPT_MODE, key)
            key
        } catch (_: UnrecoverableKeyException) {
            null
        } catch (_: KeyPermanentlyInvalidatedException) {
            null
        }
    }

    override fun delete(id: String) = store.deleteEntry(PREFIX + id)

    private companion object {
        const val PROVIDER = "AndroidKeyStore"
        const val PREFIX = "vuegodot.secure."
    }
}
