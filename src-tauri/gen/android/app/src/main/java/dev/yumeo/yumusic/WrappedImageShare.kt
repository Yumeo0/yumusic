package dev.yumeo.yumusic

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Intent
import androidx.core.content.FileProvider
import java.io.File

internal object WrappedImageShare {
  private const val RETAIN_MILLIS = 24 * 60 * 60 * 1000L

  /** True when a chooser opened, false when the image went to the clipboard. */
  fun send(
    activity: Activity,
    filename: String,
    bytes: ByteArray,
    openChooser: (Intent) -> Unit = activity::startActivity,
  ): Boolean {
    val directory = File(activity.cacheDir, "wrapped-share").apply { mkdirs() }
    val cutoff = System.currentTimeMillis() - RETAIN_MILLIS
    directory.listFiles()?.filter { it.isFile && it.lastModified() < cutoff }?.forEach { it.delete() }
    val file = File.createTempFile("wrapped-", ".png", directory)
    file.writeBytes(bytes)
    val uri = FileProvider.getUriForFile(activity, "${activity.packageName}.fileprovider", file, filename)
    val clip = ClipData("Wrapped image", arrayOf("image/png"), ClipData.Item(uri))
    val share = Intent(Intent.ACTION_SEND).apply {
      type = "image/png"
      putExtra(Intent.EXTRA_STREAM, uri)
      clipData = clip
      addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    }

    try {
      openChooser(Intent.createChooser(share, null))
      return true
    } catch (_: ActivityNotFoundException) {
      val clipboard = checkNotNull(activity.getSystemService(ClipboardManager::class.java))
      clipboard.setPrimaryClip(clip)
      return false
    }
  }
}
