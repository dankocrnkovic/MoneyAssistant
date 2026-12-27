package hr.money.app

import android.app.Activity
import android.graphics.Color
import android.graphics.drawable.ColorDrawable
import androidx.core.view.WindowCompat
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.Plugin

@InvokeArg
class BarsArgs {
  var dark: Boolean = false
}

/**
 * The status and navigation bars in the theme chosen in the app (src-tauri/src/theme.rs), which
 * may differ from the phone's: the page background behind them and icons that can be seen on it.
 */
@TauriPlugin
class ThemePlugin(private val activity: Activity) : Plugin(activity) {
  @Command
  fun bars(invoke: Invoke) {
    val dark = invoke.parseArgs(BarsArgs::class.java).dark
    activity.runOnUiThread {
      val window = activity.window
      // var(--bg) in styles.css, as in values/themes.xml and values-night/themes.xml.
      window.setBackgroundDrawable(ColorDrawable(Color.parseColor(if (dark) "#12161c" else "#f4f5f7")))
      WindowCompat.getInsetsController(window, window.decorView).apply {
        isAppearanceLightStatusBars = !dark
        isAppearanceLightNavigationBars = !dark
      }
      invoke.resolve()
    }
  }
}
