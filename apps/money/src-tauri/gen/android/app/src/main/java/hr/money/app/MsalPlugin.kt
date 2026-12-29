package hr.money.app

import android.app.Activity
import app.tauri.annotation.Command
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import com.microsoft.identity.client.AcquireTokenSilentParameters
import com.microsoft.identity.client.AuthenticationCallback
import com.microsoft.identity.client.IAuthenticationResult
import com.microsoft.identity.client.ISingleAccountPublicClientApplication
import com.microsoft.identity.client.PublicClientApplication
import com.microsoft.identity.client.SignInParameters
import java.util.concurrent.Executors

/**
 * Sign-in to the user's personal Microsoft account (MSAL) for the OneDrive sync folder; the
 * Graph calls are in src-tauri/src/onedrive.rs, which asks this plugin for an access token. The
 * app registration (client id, Android redirect per signing key) is in res/raw/msal_config.json
 * of the debug and release source sets. MSAL keeps the tokens in the app's private storage.
 */
@TauriPlugin
class MsalPlugin(private val activity: Activity) : Plugin(activity) {
  private val worker = Executors.newSingleThreadExecutor()
  private var app: ISingleAccountPublicClientApplication? = null

  /** The MSAL client, made on first use (blocking: only on the worker thread). */
  private fun client(): ISingleAccountPublicClientApplication =
    app ?: PublicClientApplication.createSingleAccountPublicClientApplication(activity, R.raw.msal_config).also { app = it }

  private fun fail(invoke: Invoke, e: Exception) {
    // Croatian, like the other error messages from the native side.
    val message = when (e.javaClass.simpleName) {
      "MsalUiRequiredException" -> "Prijava u OneDrive je istekla. Ponovno se prijavi u Postavkama."
      "MsalUserCancelException" -> "Prijava je prekinuta."
      else -> "Prijava u Microsoft nije uspjela: ${e.message}"
    }
    invoke.reject(message)
  }

  /** The signed-in account's user name (e-mail), or null. */
  @Command
  fun account(invoke: Invoke) {
    worker.execute {
      try {
        invoke.resolve(JSObject().put("username", client().currentAccount?.currentAccount?.username))
      } catch (e: Exception) {
        fail(invoke, e)
      }
    }
  }

  /** Opens Microsoft's sign-in page (once; later the account is used again). */
  @Command
  fun signIn(invoke: Invoke) {
    worker.execute {
      try {
        val client = client()
        val current = client.currentAccount?.currentAccount
        if (current != null) {
          invoke.resolve(JSObject().put("username", current.username))
          return@execute
        }
        val params = SignInParameters.builder()
          .withActivity(activity)
          .withScopes(SCOPES)
          .withCallback(object : AuthenticationCallback {
            override fun onSuccess(result: IAuthenticationResult) {
              invoke.resolve(JSObject().put("username", result.account.username))
            }
            override fun onError(exception: com.microsoft.identity.client.exception.MsalException) = fail(invoke, exception)
            override fun onCancel() = invoke.reject("Prijava je prekinuta.")
          })
          .build()
        activity.runOnUiThread { client.signIn(params) }
      } catch (e: Exception) {
        fail(invoke, e)
      }
    }
  }

  /** An access token for Microsoft Graph, renewed by MSAL when needed (no UI). */
  @Command
  fun token(invoke: Invoke) {
    worker.execute {
      try {
        val client = client()
        val account = client.currentAccount?.currentAccount
        if (account == null) {
          invoke.reject("Nisi prijavljen u OneDrive.")
          return@execute
        }
        val params = AcquireTokenSilentParameters.Builder()
          .forAccount(account)
          .fromAuthority(account.authority)
          .withScopes(SCOPES)
          .build()
        invoke.resolve(JSObject().put("token", client.acquireTokenSilent(params).accessToken))
      } catch (e: Exception) {
        fail(invoke, e)
      }
    }
  }

  @Command
  fun signOut(invoke: Invoke) {
    worker.execute {
      try {
        client().signOut()
        invoke.resolve()
      } catch (e: Exception) {
        fail(invoke, e)
      }
    }
  }

  companion object {
    /**
     * Only the app's own folder in the user's OneDrive, as in src-tauri/src/microsoft.rs; MSAL adds
     * openid, profile and offline_access.
     */
    val SCOPES = listOf("Files.ReadWrite.AppFolder")
  }
}
