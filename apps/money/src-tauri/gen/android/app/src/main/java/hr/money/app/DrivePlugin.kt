package hr.money.app

import android.accounts.Account
import android.app.Activity
import android.content.Context
import androidx.activity.result.ActivityResult
import androidx.activity.result.IntentSenderRequest
import app.tauri.annotation.ActivityCallback
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import com.google.android.gms.auth.api.identity.AuthorizationRequest
import com.google.android.gms.auth.api.identity.AuthorizationResult
import com.google.android.gms.auth.api.identity.ClearTokenRequest
import com.google.android.gms.auth.api.identity.Identity
import com.google.android.gms.common.ConnectionResult
import com.google.android.gms.common.GoogleApiAvailability
import com.google.android.gms.common.api.ApiException
import com.google.android.gms.common.api.CommonStatusCodes
import com.google.android.gms.common.api.Scope

@InvokeArg
class DriveArgs {
  /** The account (e-mail): to sign in with, or to keep. */
  var account: String? = null
  /** An access token Google has turned down. */
  var refused: String? = null
}

/**
 * Access to the app's own files in the user's Google Drive, for the sync folder; the calls to
 * Drive are in src-tauri/src/gdrive.rs, which asks this plugin for an access token. Google Play
 * services ask the user once and then renew the token. They know the app by its package and
 * signing key (an Android client in the Google Cloud project), so there is nothing to configure
 * here. The plugin only remembers which account it is; Drive tells it (gdrive.rs, "keep").
 */
@TauriPlugin
class DrivePlugin(private val activity: Activity) : Plugin(activity) {
  private val client by lazy { Identity.getAuthorizationClient(activity) }
  private val saved by lazy { activity.getSharedPreferences("gdrive", Context.MODE_PRIVATE) }
  private var account: String?
    get() = saved.getString("account", null)
    set(value) = saved.edit().putString("account", value).apply()

  // Croatian, like the other error messages from the native side.
  private fun fail(invoke: Invoke, e: Exception) {
    val code = (e as? ApiException)?.statusCode
    invoke.reject(
      when (code) {
        CommonStatusCodes.CANCELED -> "Prijava je prekinuta."
        CommonStatusCodes.NETWORK_ERROR, CommonStatusCodes.TIMEOUT -> "Google Drive nije dostupan: ${e.message}"
        CommonStatusCodes.SIGN_IN_REQUIRED, CommonStatusCodes.INVALID_ACCOUNT -> EXPIRED
        else -> "Prijava u Google nije uspjela: ${e.message}"
      }
    )
  }

  /** Only this scope, without what the user allowed the app earlier (Gmail, GmailPlugin.kt). */
  private fun request() =
    AuthorizationRequest.builder().setRequestedScopes(listOf(Scope(SCOPE))).setOptOutIncludingGrantedScopes(true)

  private fun answer(invoke: Invoke, result: AuthorizationResult) {
    val token = result.accessToken
    if (token == null || SCOPE !in result.grantedScopes) {
      invoke.reject("Aplikacija nema dopuštenje za Google Drive. Ponovno se prijavi i dopusti pristup.")
    } else {
      invoke.resolve(JSObject().put("token", token))
    }
  }

  @Command
  fun account(invoke: Invoke) = invoke.resolve(JSObject().put("account", account))

  /** Google's page to choose the account and allow access; with `account`, for that one. */
  @Command
  fun signIn(invoke: Invoke) {
    if (GoogleApiAvailability.getInstance().isGooglePlayServicesAvailable(activity) != ConnectionResult.SUCCESS) {
      invoke.reject("Ovaj uređaj nema usluge Google Play ili ih treba ažurirati.")
      return
    }
    val wanted = invoke.parseArgs(DriveArgs::class.java).account
    val request = request()
    if (wanted != null) request.setAccount(Account(wanted, GOOGLE))
    else request.setPrompt(AuthorizationRequest.Prompt.SELECT_ACCOUNT)
    client.authorize(request.build())
      .addOnSuccessListener { result ->
        val page = result.pendingIntent
        if (page == null) answer(invoke, result)
        else startIntentSenderForResult(invoke, IntentSenderRequest.Builder(page.intentSender).build(), "onSignIn")
      }
      .addOnFailureListener { fail(invoke, it) }
  }

  @ActivityCallback
  fun onSignIn(invoke: Invoke, result: ActivityResult) {
    if (result.resultCode != Activity.RESULT_OK) {
      invoke.reject("Prijava je prekinuta.")
      return
    }
    try {
      answer(invoke, client.getAuthorizationResultFromIntent(result.data))
    } catch (e: Exception) {
      fail(invoke, e)
    }
  }

  /** The account the last sign-in turned out to be. */
  @Command
  fun keep(invoke: Invoke) {
    account = invoke.parseArgs(DriveArgs::class.java).account
    invoke.resolve()
  }

  /** An access token (no UI), a new one when the last one was refused. */
  @Command
  fun token(invoke: Invoke) = tokenOf(account, invoke)

  /** The same for an account that is just signing in. */
  @Command
  fun renew(invoke: Invoke) = tokenOf(invoke.parseArgs(DriveArgs::class.java).account, invoke)

  private fun tokenOf(name: String?, invoke: Invoke) {
    if (name == null) {
      invoke.reject("Nisi prijavljen u Google Drive.")
      return
    }
    val ask = {
      client.authorize(request().setAccount(Account(name, GOOGLE)).build())
        .addOnSuccessListener { if (it.hasResolution()) invoke.reject(EXPIRED) else answer(invoke, it) }
        .addOnFailureListener { fail(invoke, it) }
    }
    val refused = invoke.parseArgs(DriveArgs::class.java).refused
    if (refused == null) ask()
    else client.clearToken(ClearTokenRequest.builder().setToken(refused).build()).addOnCompleteListener { ask() }
  }

  /** Forgets the account on this phone. Google's consent stays: withdrawing it signs out every device. */
  @Command
  fun signOut(invoke: Invoke) {
    account = null
    invoke.resolve()
  }

  companion object {
    /** Only the files this app makes, on any of the user's devices. */
    const val SCOPE = "https://www.googleapis.com/auth/drive.file"
    const val GOOGLE = "com.google"
    const val EXPIRED = "Prijava u Google Drive je istekla. Ponovno se prijavi u Postavkama."
  }
}
