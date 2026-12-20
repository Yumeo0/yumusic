package dev.yumeo.yumusic

import android.annotation.SuppressLint
import android.app.Activity
import android.app.Dialog
import android.graphics.Bitmap
import android.net.Uri
import android.view.ViewGroup
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient

/** Only an interactive consent redirect needs a view separate from the music UI. */
class YouTubeConsent(private val activity: Activity) {
  private var dialog: Dialog? = null
  val isShowing: Boolean get() = dialog?.isShowing == true

  @SuppressLint("SetJavaScriptEnabled")
  fun show(url: String) {
    if (isShowing || !isConsent(Uri.parse(url))) return
    val view = WebView(activity)
    val prompt = Dialog(activity)
    dialog = prompt
    view.settings.javaScriptEnabled = true
    view.settings.domStorageEnabled = true
    view.settings.allowFileAccess = false
    view.settings.allowContentAccess = false
    view.webViewClient = object : WebViewClient() {
      override fun shouldOverrideUrlLoading(webView: WebView, request: WebResourceRequest): Boolean {
        return request.isForMainFrame && !isConsent(request.url) && !isYouTube(request.url)
      }

      override fun onPageStarted(webView: WebView, url: String, favicon: Bitmap?) {
        if (isYouTube(Uri.parse(url))) prompt.dismiss()
      }
    }
    prompt.setTitle("YouTube playback consent")
    prompt.setContentView(view)
    prompt.setOnDismissListener {
      if (dialog === prompt) dialog = null
      (view.parent as? ViewGroup)?.removeView(view)
      view.stopLoading()
      view.destroy()
    }
    prompt.show()
    prompt.window?.setLayout(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
    view.loadUrl(url)
  }

  fun dismiss() {
    dialog?.dismiss()
  }

  private fun isConsent(url: Uri) = url.scheme == "https" && url.port in setOf(-1, 443) &&
    url.host in setOf("consent.youtube.com", "consent.google.com")

  private fun isYouTube(url: Uri) = url.scheme == "https" &&
    url.host in setOf("www.youtube.com", "m.youtube.com", "music.youtube.com")
}
