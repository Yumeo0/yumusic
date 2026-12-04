package dev.yumeo.yumusic

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.core.content.FileProvider
import java.io.File
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.Implementation
import org.robolectric.annotation.Implements

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [36], shadows = [WrappedImageShareTest.ShareFileProvider::class])
class WrappedImageShareTest {
  private val filename = "YuMusic-Wrapped-songs-2025-12-31.png"
  private val bytes = byteArrayOf(0x89.toByte(), 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)

  @Test fun shareChooserGrantsReadAccessToTheNamedPng() {
    val activity = Robolectric.buildActivity(Activity::class.java).setup().get()
    assertTrue(WrappedImageShare.send(activity, filename, bytes))

    val chooser = shadowOf(activity).nextStartedActivity
    assertEquals(Intent.ACTION_CHOOSER, chooser.action)
    val send = chooser.getParcelableExtra(Intent.EXTRA_INTENT, Intent::class.java)!!
    val uri = send.getParcelableExtra(Intent.EXTRA_STREAM, Uri::class.java)!!
    assertEquals(Intent.ACTION_SEND, send.action)
    assertEquals("image/png", send.type)
    assertEquals(uri, send.clipData!!.getItemAt(0).uri)
    assertEquals(Intent.FLAG_GRANT_READ_URI_PERMISSION, send.flags and Intent.FLAG_GRANT_READ_URI_PERMISSION)
    assertEquals(filename, uri.getQueryParameter("displayName"))
    assertArrayEquals(bytes, checkNotNull(ShareFileProvider.file).readBytes())
  }

  @Test fun absentChooserCopiesAnImageUri() {
    val activity = Robolectric.buildActivity(NoChooserActivity::class.java).setup().get()
    assertFalse(WrappedImageShare.send(activity, filename, bytes))

    val clip = activity.getSystemService(ClipboardManager::class.java)!!.primaryClip!!
    assertTrue(clip.description.hasMimeType("image/png"))
    val uri = clip.getItemAt(0).uri
    assertEquals(filename, uri.getQueryParameter("displayName"))
    assertArrayEquals(bytes, checkNotNull(ShareFileProvider.file).readBytes())
  }

  class NoChooserActivity : Activity() {
    override fun startActivity(intent: Intent) {
      throw ActivityNotFoundException()
    }
  }

  // AndroidX FileProvider expects Android's path separator, including in its URI checks.
  @Implements(FileProvider::class)
  class ShareFileProvider {
    companion object {
      var file: File? = null

      @JvmStatic
      @Implementation
      fun getUriForFile(context: Context, authority: String, file: File, displayName: String): Uri {
        assertEquals("${context.packageName}.fileprovider", authority)
        this.file = file
        return Uri.Builder().scheme("content").authority(authority)
          .appendPath("wrapped_share").appendPath(file.name)
          .appendQueryParameter("displayName", displayName).build()
      }
    }
  }
}
