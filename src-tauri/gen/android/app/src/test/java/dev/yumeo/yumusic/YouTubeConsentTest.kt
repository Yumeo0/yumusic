package dev.yumeo.yumusic

import android.app.Activity
import android.view.ViewGroup
import android.webkit.WebView
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowDialog

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class YouTubeConsentTest {
  @Test fun onlyConsentOpensAViewAndReturningToYouTubeClosesIt() {
    val activity = Robolectric.buildActivity(Activity::class.java).setup()
    val consent = YouTubeConsent(activity.get())
    try {
      consent.show("https://consent.youtube.com.example.org/")
      consent.show("http://consent.google.com/")
      assertFalse(consent.isShowing)
      consent.show("https://consent.youtube.com/")
      val dialog = ShadowDialog.getLatestDialog()
      assertTrue(consent.isShowing)
      consent.show("https://consent.google.com/")
      assertSame(dialog, ShadowDialog.getLatestDialog())

      val root = dialog.findViewById<ViewGroup>(android.R.id.content)
      val view = root.getChildAt(0) as WebView
      val client = shadowOf(view).webViewClient
      client.onPageStarted(view, "https://consent.google.com/", null)
      assertTrue(consent.isShowing)
      client.onPageStarted(view, "https://www.youtube.com/", null)
      assertFalse(consent.isShowing)
    } finally {
      consent.dismiss()
      activity.pause().stop().destroy()
    }
  }
}
