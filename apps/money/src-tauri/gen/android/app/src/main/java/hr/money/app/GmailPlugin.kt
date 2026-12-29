package hr.money.app

import android.accounts.Account
import android.app.Activity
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
class GmailArgs {
  /** The account (e-mail): to sign in with, or whose token it is. */
  var account: String? = null
  /** An access token Google has turned down. */
  var refused: String? = null
}

/**
 * Access to the bills in the user's Gmail accounts; the calls to Gmail and the list of accounts are
 * in src-tauri/src/gmail.rs, which asks this plugin for access tokens. Like DrivePlugin, Google Play
 * services ask the user and renew the token. The two are apart: see google_scopes.rs.
 */
@TauriPlugin
class GmailPlugin(private val activity: Activity) : Plugin(activity) {
  private val client by lazy { Identity.getAuthorizationClient(activity) }

  // Croatian, like the other error messages from the native side.
  private fun fail(invoke: Invoke, e: Exception) {
    invoke.reject(
      when ((e as? ApiException)?.statusCode) {
        CommonStatusCodes.CANCELED -> "Prijava je prekinuta."
        CommonStatusCodes.NETWORK_ERROR, CommonStatusCodes.TIMEOUT -> "Gmail nije dostupan: ${e.message}"
        CommonStatusCodes.SIGN_IN_REQUIRED, CommonStatusCodes.INVALID_ACCOUNT -> EXPIRED
        else -> "Prijava u Google nije uspjela: ${e.message}"
      }
    )
  }

  /** Only this scope, without what the user allowed the app earlier (Google Drive). */
  private fun request() =
    AuthorizationRequest.builder().setRequestedScopes(listOf(Scope(SCOPE))).setOptOutIncludingGrantedScopes(true)

  private fun answer(invoke: Invoke, result: AuthorizationResult) {
    val token = result.accessToken
    if (token == null || SCOPE !in result.grantedScopes) {
      invoke.reject("Aplikacija nema dopuštenje za Gmail. Ponovno poveži Gmail i dopusti čitanje pošte.")
    } else {
      invoke.resolve(JSObject().put("token", token))
    }
  }

  /** Google's page to choose the account and allow access; with `account`, for that one. */
  @Command
  fun signIn(invoke: Invoke) {
    if (GoogleApiAvailability.getInstance().isGooglePlayServicesAvailable(activity) != ConnectionResult.SUCCESS) {
      invoke.reject("Ovaj uređaj nema usluge Google Play ili ih treba ažurirati.")
      return
    }
    val wanted = invoke.parseArgs(GmailArgs::class.java).account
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

  /** An access token of `account` (no UI), a new one when the last one was refused. */
  @Command
  fun token(invoke: Invoke) {
    val args = invoke.parseArgs(GmailArgs::class.java)
    val name = args.account
    if (name == null) {
      invoke.reject("Gmail nije povezan.")
      return
    }
    val ask = {
      client.authorize(request().setAccount(Account(name, GOOGLE)).build())
        .addOnSuccessListener { if (it.hasResolution()) invoke.reject(EXPIRED) else answer(invoke, it) }
        .addOnFailureListener { fail(invoke, it) }
    }
    val refused = args.refused
    if (refused == null) ask()
    else client.clearToken(ClearTokenRequest.builder().setToken(refused).build()).addOnCompleteListener { ask() }
  }

  companion object {
    const val SCOPE = "https://www.googleapis.com/auth/gmail.readonly"
    const val GOOGLE = "com.google"
    const val EXPIRED = "Prijava u Gmail je istekla ili je opozvana. Ponovno poveži Gmail."
  }
}
