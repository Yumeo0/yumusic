package dev.yumeo.yumusic.audio

import android.content.Context
import android.content.Intent
import android.webkit.WebView
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import androidx.media3.common.util.UnstableApi
import java.lang.ref.WeakReference
import org.json.JSONObject

/** Only JNI calls from the trusted Tauri command bridge can issue player commands. */
@UnstableApi
object AudioBridge {
  private var view = WeakReference<WebView>(null)
  private val pending = ArrayDeque<JSONObject>()
  private var metadata: JSONObject? = null
  private var playbackService: PlaybackService? = null

  private val main = Handler(Looper.getMainLooper())
  private var paused = false
  private var screenInteractive = true
  private var wrappedShareVisible = false
  private var playbackRequested = false
  private var playbackActive = false
  private var wakeLock: PowerManager.WakeLock? = null
  private const val HANDOFF_GRACE_MS = 35000L
  private val suspendView = Runnable {
    playbackActive = false
    releaseWakeLock()
    applyLifecycle()
  }

  private fun releaseWakeLock() {
    wakeLock?.let { if (it.isHeld) it.release() }
  }

  private fun keepAwake() {
    // ExoPlayer releases its own lock at STATE_ENDED, before JS has loaded
    // the next stream. Cover playback plus the bounded handoff grace period.
    wakeLock?.let { if (!it.isHeld) it.acquire() }
  }

  private fun applyLifecycle() {
    val target = view.get() ?: return
    val keepAudioActive = playbackActive || wrappedShareVisible && screenInteractive
    (target as? BackgroundAudioWebView)?.setAudioActive(keepAudioActive)
    if (!paused || keepAudioActive) target.onResume() else target.onPause()
  }
  val wrappedForeground: Boolean get() = screenInteractive && (!paused || wrappedShareVisible)

  private fun syncWrappedForeground() {
    val foreground = wrappedForeground
    val sharing = wrappedShareVisible && screenInteractive
    val target = view.get()
    target?.post {
      if (view.get() === target) target.evaluateJavascript(
        "window.__yumusicWrappedForeground = $foreground; " +
          "window.__yumusicWrappedShareVisible = $sharing; " +
          "window.dispatchEvent(new Event('yumusic-wrapped-foreground'))",
        null
      )
    }
    // Let JS see the visibility change before the native crossfade result.
    if (!foreground) playbackService?.pauseWrappedPreviews()
  }

  fun hostPaused() {
    paused = true
    syncWrappedForeground()
    applyLifecycle()
  }

  fun hostResumed() {
    paused = false
    wrappedShareVisible = false
    applyLifecycle()
    syncWrappedForeground()
  }

  fun setWrappedShareVisible(visible: Boolean) {
    if (wrappedShareVisible == visible) return
    wrappedShareVisible = visible
    syncWrappedForeground()
    applyLifecycle()
  }

  fun screenInteractive(interactive: Boolean) {
    if (screenInteractive == interactive) return
    screenInteractive = interactive
    syncWrappedForeground()
    applyLifecycle()
  }
  fun playback(active: Boolean) {
    if (playbackRequested == active) return
    playbackRequested = active
    main.removeCallbacks(suspendView)
    if (active) { playbackActive = true; keepAwake(); applyLifecycle() }
    // Leave time for the next track's asynchronous attestation/stream load.
    else main.postDelayed(suspendView, HANDOFF_GRACE_MS)
  }
  fun attach(webView: WebView) {
    (view.get() as? BackgroundAudioWebView)?.setAudioActive(false)
    releaseWakeLock()
    wakeLock = (webView.context.applicationContext.getSystemService(Context.POWER_SERVICE) as PowerManager)
      .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "YuMusic:AudioProducer").apply { setReferenceCounted(false) }
    view = WeakReference(webView)
    if (playbackActive) keepAwake()
    applyLifecycle()
    syncWrappedForeground()
  }
  fun detach(webView: WebView?) {
    if (view.get() === webView) {
      (webView as? BackgroundAudioWebView)?.setAudioActive(false)
      view.clear()
      main.removeCallbacks(suspendView)
      releaseWakeLock()
      wakeLock = null
      playbackActive = playbackRequested
    }
  }
  fun emit(event: JSONObject) {
    val target = view.get() ?: return
    target.post {
      if (view.get() === target)
        target.evaluateJavascript("window.dispatchEvent(new CustomEvent('yumusic-native-audio',{detail:${event}}))", null)
    }
  }
  fun command(context: Context, data: String) {
    val command = JSONObject(data)
    val service = playbackService
    if (service != null) service.command(command)
    else {
      pending.addLast(command)
      context.startService(Intent(context, PlaybackService::class.java))
    }
  }
  fun attachService(service: PlaybackService) {
    playbackService = service
    metadata?.let { service.metadata(it) }
    while (pending.isNotEmpty()) service.command(pending.removeFirst())
  }
  fun detachService(service: PlaybackService) {
    if (playbackService === service) playbackService = null
  }
  fun metadata(data: String) {
    val snapshot = JSONObject(data)
    metadata = snapshot
    playbackService?.metadata(snapshot)
  }
  fun append(deck: Int, id: String, epoch: Int, bytes: ByteArray): Boolean =
    playbackService?.append(deck, id, epoch, bytes) ?: true
}
