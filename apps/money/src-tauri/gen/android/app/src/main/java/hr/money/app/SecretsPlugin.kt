package hr.money.app

import android.app.Activity
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import java.io.File
import java.security.GeneralSecurityException
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

@InvokeArg
class SecretArgs {
  lateinit var name: String
  var value: String? = null
}

/**
 * Small secrets (API keys) for src-tauri/src/secrets.rs: AES-256-GCM with a key that never leaves
 * the Android Keystore. The encrypted files are in the app's no-backup folder, so neither the
 * phone's cloud backup nor a transfer to a new phone carries them (the Keystore key would not
 * follow anyway). Never logged; called from Rust only.
 */
@TauriPlugin
class SecretsPlugin(private val activity: Activity) : Plugin(activity) {
  private fun file(name: String): File {
    require(name.matches(Regex("[a-z0-9-]+"))) { "name" }
    return File(File(activity.noBackupFilesDir, "secrets"), name)
  }

  private fun existingKey(): SecretKey? =
    KeyStore.getInstance(STORE).apply { load(null) }.getKey(ALIAS, null) as SecretKey?

  private fun key(): SecretKey = existingKey() ?: KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, STORE).run {
    init(
      KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
        .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
        .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
        .setKeySize(256)
        .build()
    )
    generateKey()
  }

  private fun fail(invoke: Invoke, e: Exception) = invoke.reject("Android Keystore: ${e.javaClass.simpleName}")

  /** The secret, or null when there is none (or its Keystore key is gone: it must be entered again). */
  @Command
  fun get(invoke: Invoke) {
    try {
      val file = file(invoke.parseArgs(SecretArgs::class.java).name)
      invoke.resolve(JSObject().put("value", if (file.exists()) decrypt(file) else null))
    } catch (e: Exception) {
      fail(invoke, e)
    }
  }

  private fun decrypt(file: File): String? {
    val key = existingKey() ?: return null
    val data = Base64.decode(file.readText(), Base64.NO_WRAP)
    return try {
      val cipher = Cipher.getInstance(CIPHER)
      cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(128, data, 0, IV_LENGTH))
      String(cipher.doFinal(data, IV_LENGTH, data.size - IV_LENGTH), Charsets.UTF_8)
    } catch (_: GeneralSecurityException) {
      null
    }
  }

  @Command
  fun set(invoke: Invoke) {
    try {
      val args = invoke.parseArgs(SecretArgs::class.java)
      val file = file(args.name)
      val cipher = Cipher.getInstance(CIPHER)
      // The Keystore makes a fresh IV for every encryption.
      cipher.init(Cipher.ENCRYPT_MODE, key())
      val data = cipher.iv + cipher.doFinal(args.value!!.toByteArray(Charsets.UTF_8))
      file.parentFile!!.mkdirs()
      file.writeText(Base64.encodeToString(data, Base64.NO_WRAP))
      invoke.resolve()
    } catch (e: Exception) {
      fail(invoke, e)
    }
  }

  @Command
  fun delete(invoke: Invoke) {
    try {
      val file = file(invoke.parseArgs(SecretArgs::class.java).name)
      if (file.exists() && !file.delete()) throw java.io.IOException()
      invoke.resolve()
    } catch (e: Exception) {
      fail(invoke, e)
    }
  }

  companion object {
    private const val STORE = "AndroidKeyStore"
    private const val ALIAS = "hr.money.app.secrets"
    private const val CIPHER = "AES/GCM/NoPadding"
    private const val IV_LENGTH = 12
  }
}
