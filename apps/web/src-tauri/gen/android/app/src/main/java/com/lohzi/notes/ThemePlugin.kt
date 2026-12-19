package com.lohzi.notes

import android.app.Activity
import android.content.res.Configuration
import android.graphics.Color
import android.view.View
import android.webkit.WebView
import androidx.core.view.WindowInsetsControllerCompat
import app.tauri.annotation.Command
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.Plugin

/**
 * Receives the web app's resolved theme so the native background behind the system bars and
 * the status/navigation bar icon colours match the in-app choice. The activity theme only
 * follows the OS DayNight mode, so without this the bar bands stay white in dark mode while
 * the system is light (and the icons would be unreadable on the opposite mismatch).
 */
@TauriPlugin
class ThemePlugin(private val activity: Activity) : Plugin(activity) {
  private val darkBackground = Color.parseColor("#09090b")
  private val lightBackground = Color.parseColor("#f8fafc")

  private fun applyTheme(dark: Boolean) {
    activity.runOnUiThread {
      val background = if (dark) darkBackground else lightBackground
      activity.window.decorView.setBackgroundColor(background)
      activity.findViewById<View>(android.R.id.content)?.setBackgroundColor(background)
      WindowInsetsControllerCompat(activity.window, activity.window.decorView).apply {
        isAppearanceLightStatusBars = !dark
        isAppearanceLightNavigationBars = !dark
      }
    }
  }

  override fun load(webView: WebView) {
    super.load(webView)
    // DayNight-aware default until the web app reports the user's stored preference.
    val nightMode = activity.resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK
    applyTheme(nightMode == Configuration.UI_MODE_NIGHT_YES)
  }

  @Command
  fun setDark(invoke: Invoke) {
    try {
      val dark = invoke.getArgs().getBoolean("dark", false)
      applyTheme(dark)
      invoke.resolve()
    } catch (ex: Exception) {
      invoke.reject(ex.message)
    }
  }
}
