package com.lohzi.notes

import android.os.Build
import android.os.Bundle
import android.view.View
import android.webkit.WebView
import androidx.activity.enableEdgeToEdge
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat

class MainActivity : TauriActivity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)

    // Chromium WebViews before 140 ignore env(safe-area-inset-*) on edge-to-edge windows, so
    // pad the content container by the system-bar, display-cutout and IME insets ourselves.
    // Including ime() lifts the WebView (and the mobile editor dock) above the soft keyboard;
    // the app manifest's adjustResize makes the IME insets dispatch on older releases. Newer
    // WebViews pass the insets to CSS (viewport-fit=cover), index.css consumes them there, and
    // `interactive-widget=resizes-content` shrinks the layout viewport for the keyboard.
    val webViewVersion = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      WebView.getCurrentWebViewPackage()?.versionName ?: ""
    } else {
      ""
    }
    val webViewMajor = webViewVersion.substringBefore('.').toIntOrNull() ?: 0
    if (webViewMajor >= 140) return

    val content = findViewById<View>(android.R.id.content)
    ViewCompat.setOnApplyWindowInsetsListener(content) { view, insets ->
      val bars = insets.getInsets(
        WindowInsetsCompat.Type.systemBars() or
          WindowInsetsCompat.Type.displayCutout() or
          WindowInsetsCompat.Type.ime(),
      )
      view.setPadding(bars.left, bars.top, bars.right, bars.bottom)
      insets
    }
  }
}
