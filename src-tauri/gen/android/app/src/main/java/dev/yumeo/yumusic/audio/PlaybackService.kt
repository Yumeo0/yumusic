package dev.yumeo.yumusic.audio

import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.media.AudioManager
import android.media.audiofx.AudioEffect
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.ForwardingPlayer
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import androidx.media3.common.PlaybackException
import androidx.media3.common.PlaybackParameters
import androidx.media3.common.Player
import androidx.media3.common.Timeline
import androidx.media3.common.audio.AudioFocusRequestCompat
import androidx.media3.common.audio.AudioManagerCompat
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.DefaultLoadControl
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.analytics.AnalyticsListener
import androidx.media3.exoplayer.source.ClippingMediaSource
import androidx.media3.session.MediaSession
import androidx.media3.session.MediaSessionService
import dev.yumeo.yumusic.MainActivity
import java.io.File
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.sin
import org.json.JSONObject

/** The service owns Android's decoders, AudioTrack, focus and system media session.
 * Both decks share one audio session so an external equalizer also covers crossfades. */
@UnstableApi
class PlaybackService internal constructor(private val createPlayer: ((Context) -> ExoPlayer)?) : MediaSessionService() {
  private companion object {
    const val CLOCK_INTERVAL_MS = 250L
  }

  constructor() : this(null)

  private class Deck(val player: ExoPlayer) {
    var id = ""
    var source: SabrMediaSource? = null
    var volume = 1f
    var resumeOnFocus = false

    // Keep Android's temporary ducking independent of the crossfade envelope.
    var mixVolume = 1f
      set(value) { field = value; player.volume = value * focusMultiplier }
    var focusMultiplier = 1f
      set(value) { field = value; player.volume = mixVolume * value }
  }
  internal class Crossfade(
    val from: Int,
    val to: Int,
    private var durationMs: Long,
  ) {
    var incomingAudioStarted = false
    var mixed = false
    val completed get() = mixed || progress == 1.0
    var startPositionMs: Long? = null
      private set
    var progress = 0.0
      private set
    private var lastTickMs: Long? = null

    fun suspendClock() { lastTickMs = null }

    // With a full AudioTrack buffer, Media3 can publish the same position for
    // ~250 ms. Interpolate while both decks play, at most one update ahead.
    fun advance(positionMs: Long, trackDurationMs: Long, ended: Boolean, speed: Float, nowMs: Long) {
      if (ended) {
        progress = 1.0
        return
      }
      val start = startPositionMs ?: positionMs.also {
        startPositionMs = it
        if (trackDurationMs > it) durationMs = minOf(durationMs, trackDurationMs - it)
      }
      val elapsed = (positionMs - start).toDouble()
      val step = (nowMs - (lastTickMs ?: nowMs)) * speed
      lastTickMs = nowMs
      val estimate = (progress * durationMs + step).coerceIn(elapsed, elapsed + CLOCK_INTERVAL_MS)
      progress = (estimate / durationMs).coerceIn(progress, 1.0)
    }
  }
  private lateinit var decks: Array<Deck>
  private var queueOutput: QueueOutput? = null
  private val wrappedPreviews = mutableMapOf<Int, Deck>()
  private var crossfade: Crossfade? = null
  private var session: MediaSession? = null
  private var active = 0
  private var audioSession = 0
  private val music = AudioAttributes.Builder().setUsage(C.USAGE_MEDIA).setContentType(C.AUDIO_CONTENT_TYPE_MUSIC).build()
  private val audioManager by lazy { AudioManagerCompat.getAudioManager(this) }
  private var queueFocus: QueueFocus? = null
  private var snapshot = JSONObject()
  private val main = Handler(Looper.getMainLooper())
  private val replacementTimeout = Runnable {
    if (decks.none { playingOrBuffering(it) || it.resumeOnFocus }) {
      // An ended player retains playWhenReady. A later seek must not restart it without focus.
      decks[active].player.pause()
      releaseQueueFocus()
    }
  }
  private val fadeTick = Runnable { advanceCrossfade() }
  private val clock = object : Runnable {
    override fun run() {
      decks.forEachIndexed { i, deck -> if (deck.id.isNotEmpty()) publish(i) }
      wrappedPreviews.keys.forEach(::publish)
      main.postDelayed(this, CLOCK_INTERVAL_MS)
    }
  }

  override fun onCreate() {
    super.onCreate()
    audioSession = audioManager.generateAudioSessionId()
    if (createPlayer == null) queueOutput = QueueOutput(this) { message ->
      main.post {
        val deck = decks[active]
        if (deck.id.isNotEmpty()) AudioBridge.emit(JSONObject().put("type", "error")
          .put("deck", active).put("id", deck.id).put("message", message))
      }
    }
    decks = Array(2, ::buildDeck)
    val activity = PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
    session = MediaSession.Builder(this, SystemPlayer(decks[0].player))
      .setSessionActivity(activity)
      .setCallback(object : MediaSession.Callback {
        override fun onConnect(session: MediaSession, controller: MediaSession.ControllerInfo): MediaSession.ConnectionResult =
          if (controller.isTrusted || controller.packageName == packageName) super.onConnect(session, controller)
          else MediaSession.ConnectionResult.reject()
      }).build()
    // Playback starts through JNI, without a MediaController binding. Register
    // immediately so MediaSessionService manages the notification/foreground
    // lifetime even when no external controller has connected yet.
    addSession(session!!)
    effects(AudioEffect.ACTION_OPEN_AUDIO_EFFECT_CONTROL_SESSION)
    AudioBridge.attachService(this)
    main.post(clock)
  }

  override fun onGetSession(controllerInfo: MediaSession.ControllerInfo) = session

  // Preview decks are created on demand and stay outside the system media session.
  private fun deckAt(index: Int): Deck? = decks.getOrNull(index) ?: wrappedPreviews[index]

  private fun buildDeck(index: Int): Deck {
    val player = createPlayer?.invoke(this) ?: if (index < 2) checkNotNull(queueOutput).player(this, index)
      else ExoPlayer.Builder(this)
        .setLoadControl(DefaultLoadControl.Builder().setBufferDurationsMs(15000, 45000, 500, 1000).build())
        .build()
    player.apply {
      // The service holds focus across both queue decks. Wrapped previews manage their own.
      setAudioAttributes(music, index in 2..3)
      setAudioSessionId(audioSession)
      setHandleAudioBecomingNoisy(true)
      setWakeMode(C.WAKE_MODE_LOCAL)
      addAnalyticsListener(object : AnalyticsListener {
        override fun onAudioPositionAdvancing(eventTime: AnalyticsListener.EventTime, playoutStartSystemTimeMs: Long) {
          val fade = crossfade ?: return
          if (fade.to != index || eventTime.timeline.isEmpty) return
          val item = eventTime.timeline.getWindow(eventTime.windowIndex, Timeline.Window()).mediaItem
          if (item.mediaId == deckAt(index)?.id) fade.incomingAudioStarted = true
        }
      })
      addListener(object : Player.Listener {
        override fun onPlaybackStateChanged(playbackState: Int) {
          if (index == active && playbackState == Player.STATE_ENDED) awaitReplacement()
        }
        override fun onPlayWhenReadyChanged(playWhenReady: Boolean, reason: Int) {
          if (index == active && reason == Player.PLAY_WHEN_READY_CHANGE_REASON_AUDIO_BECOMING_NOISY) {
            releaseQueueFocus()
          }
        }
        override fun onEvents(player: Player, events: Player.Events) {
          if (events.containsAny(Player.EVENT_PLAYBACK_STATE_CHANGED,
              Player.EVENT_PLAY_WHEN_READY_CHANGED, Player.EVENT_IS_PLAYING_CHANGED,
              Player.EVENT_POSITION_DISCONTINUITY, Player.EVENT_TIMELINE_CHANGED,
              Player.EVENT_PLAYBACK_SUPPRESSION_REASON_CHANGED)) publish(index)
        }
        override fun onPlayerError(error: PlaybackException) {
          val id = deckAt(index)?.id ?: return
          AudioBridge.emit(JSONObject().put("type", "error").put("deck", index).put("id", id).put("message", error.message ?: "Native playback failed"))
        }
      })
    }
    return Deck(player)
  }

  // Stopping an ExoPlayer abandons its focus request, even if the other deck
  // is already audible. Keep one request until queue playback actually stops.
  private inner class QueueFocus : AudioManager.OnAudioFocusChangeListener {
    val request = AudioFocusRequestCompat.Builder(AudioManager.AUDIOFOCUS_GAIN)
      .setAudioAttributes(music)
      .setOnAudioFocusChangeListener(this, main)
      .build()
    var interrupted = false
      private set

    override fun onAudioFocusChange(change: Int) {
      if (queueFocus !== this) return
      when (change) {
        AudioManager.AUDIOFOCUS_LOSS_TRANSIENT_CAN_DUCK -> decks.forEach { it.focusMultiplier = 0.2f }
        AudioManager.AUDIOFOCUS_GAIN -> {
          interrupted = false
          decks.forEach {
            it.focusMultiplier = 1f
            if (it.resumeOnFocus) {
              it.resumeOnFocus = false
              it.player.play()
            }
          }
        }
        AudioManager.AUDIOFOCUS_LOSS, AudioManager.AUDIOFOCUS_LOSS_TRANSIENT -> {
          interrupted = change == AudioManager.AUDIOFOCUS_LOSS_TRANSIENT
          if (crossfade?.completed != true) clearCrossfade(active)
          decks.forEach {
            if (it.id.isNotEmpty() && it.player.playWhenReady) {
              it.resumeOnFocus = interrupted
              it.player.pause()
            }
          }
          if (!interrupted) releaseQueueFocus()
        }
      }
    }
  }

  private fun requestQueueFocus(deck: Deck): Boolean {
    main.removeCallbacks(replacementTimeout)
    if (queueFocus == null) {
      val focus = QueueFocus()
      val result = AudioManagerCompat.requestAudioFocus(audioManager, focus.request)
      if (result != AudioManager.AUDIOFOCUS_REQUEST_GRANTED) return false
      queueFocus = focus
    }
    // A transient loss can arrive while a manual skip has neither deck loaded.
    deck.resumeOnFocus = queueFocus?.interrupted == true
    return !deck.resumeOnFocus
  }

  // JS may still be choosing the next track after an end or a manual skip.
  private fun awaitReplacement() {
    main.removeCallbacks(replacementTimeout)
    if (queueFocus != null) main.postDelayed(replacementTimeout, 5000)
  }

  private fun releaseQueueFocus() {
    main.removeCallbacks(replacementTimeout)
    val focus = queueFocus ?: return
    queueFocus = null
    AudioManagerCompat.abandonAudioFocusRequest(audioManager, focus.request)
    decks.forEach { it.resumeOnFocus = false; it.focusMultiplier = 1f }
  }

  fun command(value: JSONObject) {
    val index = value.optInt("deck", 0)
    val op = value.getString("op")
    val preview = index in 2..3
    val deck = deckAt(index) ?: if (preview && op == "load") wrappedPreviews.getOrPut(index) { buildDeck(index) } else return
    if (op == "crossfade") {
      startCrossfade(index, value)
      return
    }
    if (op != "load" && (preview || op != "stop") && value.optString("id") != deck.id) return
    when (op) {
      "load" -> {
        clearCrossfade(index)
        deck.resumeOnFocus = false
        deck.source?.queue?.restart()
        deck.player.stop()
        deck.id = value.getString("id")
        deck.source = null
        deck.volume = value.optDouble("volume", 1.0).toFloat().coerceIn(0f, 1f)
        deck.mixVolume = deck.volume
        val path = value.optString("path")
        val item = item(deck.id, if (path.isNotEmpty()) Uri.fromFile(File(path)) else Uri.parse("sabr://audio/${deck.id}"))
        if (path.isNotEmpty()) deck.player.setMediaSource(IndexedAudioFile.create(item, path, (value.optDouble("duration", 0.0) * 1_000_000).toLong()))
        else {
          val id = deck.id
          val source = SabrMediaSource(value.getString("mime"), (value.optDouble("duration", 0.0) * 1_000_000).toLong()) { epoch, time ->
            AudioBridge.emit(JSONObject().put("type", "stream").put("deck", index).put("id", id).put("epoch", epoch).put("position", time / 1000.0))
          }
          deck.source = source
          val media = source.create(item)
          val previewEnd = if (preview) value.optDouble("previewEnd", 0.0) else 0.0
          deck.player.setMediaSource(
            if (previewEnd > 0) ClippingMediaSource.Builder(media).setEndPositionUs((previewEnd * 1_000_000).toLong()).build()
            else media
          )
        }
        if (!preview && (index == active || decks[active].id.isEmpty() || value.optBoolean("autoPlay"))) activate(index)
        deck.player.playWhenReady = value.optBoolean("autoPlay") &&
          (if (preview) AudioBridge.wrappedForeground else requestQueueFocus(deck))
        deck.player.prepare()
      }
      "play" -> {
        if (preview && !AudioBridge.wrappedForeground) return
        if (!preview) {
          activate(index)
          if (!requestQueueFocus(deck)) return publish(index)
        } else deck.player.setAudioAttributes(deck.player.audioAttributes, true)
        deck.player.play()
      }
      "pause" -> {
        clearCrossfade(index)
        deck.resumeOnFocus = false
        deck.player.pause()
        if (index == active) releaseQueueFocus()
      }
      "seek" -> {
        clearCrossfade(index)
        deck.player.seekTo((value.getDouble("value").coerceAtLeast(0.0) * 1000).toLong())
      }
      "volume" -> {
        deck.volume = value.getDouble("value").toFloat().coerceIn(0f, 1f)
        val fade = crossfade
        if (fade == null || (index != fade.from && index != fade.to)) deck.mixVolume = deck.volume
        else if (queueOutput != null && index == fade.from && index == active) {
          deck.mixVolume = deck.volume
          decks[fade.to].mixVolume = deck.volume
        }
      }
      "rate" -> deck.player.playbackParameters = PlaybackParameters(value.getDouble("value").toFloat().coerceIn(0.5f, 2f))
      "end" -> deck.source?.queue?.finish(value.getInt("epoch"), value.optString("error").ifEmpty { null })
      "stop" -> {
        // A late teardown must not stop a newer track mounted on the same deck.
        if (value.optString("id") != deck.id) return
        clearCrossfade(index, handoff = true)
        deck.source?.queue?.restart()
        deck.source = null
        deck.id = ""
        deck.resumeOnFocus = false
        if (index == active) {
          val other = 1 - index
          if (decks[other].id.isNotEmpty()) {
            activate(other)
            if (!decks[other].player.playWhenReady) awaitReplacement()
          } else if (value.optBoolean("replacing")) awaitReplacement()
          else releaseQueueFocus()
        }
        deck.player.stop()
        deck.player.clearMediaItems()
        if (preview) {
          wrappedPreviews.remove(index)
          deck.player.release()
        }
      }
    }
    if (op != "volume" && op != "rate") publish(index)
  }

  fun pauseWrappedPreviews() {
    crossfade?.takeIf { it.from in 2..3 }?.let { clearCrossfade(it.from) }
    wrappedPreviews.values.forEach { it.player.pause() }
  }

  private fun startCrossfade(index: Int, value: JSONObject) {
    val id = value.optString("id")
    val nextIndex = value.optInt("nextDeck", -1)
    val nextId = value.optString("nextId")
    val preview = index in 2..3
    val from = deckAt(index) ?: return
    val next = deckAt(nextIndex)
    val outgoing = from.player
    val durationMs = (value.optDouble("seconds", -1.0) * 1000).toLong()
    // A zero-duration handover is only allowed at a natural track boundary.
    if (crossfade != null || (preview && !AudioBridge.wrappedForeground) ||
      (!preview && index != active) || preview != (nextIndex in 2..3) || nextIndex == index ||
      id.isEmpty() || from.id != id || nextId.isEmpty() || next?.id != nextId ||
      !outgoing.playWhenReady || durationMs < 0 ||
      (durationMs == 0L && outgoing.playbackState != Player.STATE_ENDED)) {
      crossfadeResult(index, id, nextId, false)
      return
    }
    val fade = Crossfade(index, nextIndex, durationMs)
    crossfade = fade
    val output = queueOutput
    if (!preview && output != null) {
      next.mixVolume = from.volume
      output.transition(index, nextIndex, durationMs, (outgoing.duration - outgoing.currentPosition).coerceAtLeast(0),
        outgoing.playbackParameters.speed) { completed ->
        main.post {
          if (crossfade !== fade) return@post
          if (!completed) clearCrossfade(index)
          else {
            fade.mixed = true
            crossfadeResult(index, id, nextId, true)
          }
        }
      }
      next.player.play()
      return
    }
    // Keep the outgoing gain until both decks can render audio.
    if (preview) next.player.setAudioAttributes(next.player.audioAttributes, false)
    next.mixVolume = 0f
    next.player.play()
    main.post(fadeTick)
  }

  private fun advanceCrossfade() {
    val fade = crossfade ?: return
    val from = deckAt(fade.from) ?: return
    val to = deckAt(fade.to) ?: return
    val outgoing = from.player
    val incoming = to.player
    val ended = outgoing.playbackState == Player.STATE_ENDED
    if ((!ended && !outgoing.playWhenReady) ||
      outgoing.playbackSuppressionReason != Player.PLAYBACK_SUPPRESSION_REASON_NONE ||
      !incoming.playWhenReady || incoming.playbackState == Player.STATE_IDLE ||
      incoming.playbackState == Player.STATE_ENDED ||
      (!incoming.isPlaying && (ended || fade.startPositionMs != null))) {
      clearCrossfade(fade.from)
      return
    }
    // Media3 reports isPlaying before the audio output starts advancing.
    if (fade.incomingAudioStarted && incoming.isPlaying && (outgoing.isPlaying || ended)) {
      fade.advance(outgoing.currentPosition, outgoing.duration, ended, outgoing.playbackParameters.speed, SystemClock.elapsedRealtime())
      val angle = fade.progress * PI / 2
      from.mixVolume = if (fade.progress == 1.0) 0f else from.volume * cos(angle).toFloat()
      val incomingVolume = if (fade.from in 2..3) to.volume else from.volume
      to.mixVolume = incomingVolume * sin(angle).toFloat()
      if (fade.progress == 1.0) {
        // Keep the final gains until the queue promotes the incoming deck and stops this one.
        crossfadeResult(fade.from, from.id, to.id, true)
        return
      }
    } else fade.suspendClock()
    main.postDelayed(fadeTick, 16)
  }

  private fun clearCrossfade(index: Int, handoff: Boolean = false) {
    val fade = crossfade ?: return
    if (index != fade.from && index != fade.to) return
    crossfade = null
    main.removeCallbacks(fadeTick)
    val from = deckAt(fade.from) ?: return
    val to = deckAt(fade.to) ?: return
    val completed = fade.completed
    if (fade.from in 0..1 && !completed) queueOutput?.cancel()
    if (handoff && index == fade.from && completed) {
      if (fade.from in 2..3) {
        from.player.setAudioAttributes(from.player.audioAttributes, false)
        to.player.setAudioAttributes(to.player.audioAttributes, true)
      } else {
        to.volume = from.volume
      }
      to.mixVolume = to.volume
      return
    }
    from.mixVolume = from.volume
    to.player.pause()
    to.mixVolume = to.volume
    if (!completed) crossfadeResult(fade.from, from.id, to.id, false)
  }

  private fun crossfadeResult(index: Int, id: String, nextId: String, completed: Boolean) {
    AudioBridge.emit(JSONObject().put("type", "crossfade").put("deck", index).put("id", id)
      .put("nextId", nextId).put("completed", completed))
  }

  private fun activate(index: Int) {
    if (active != index) {
      active = index
      session?.setPlayer(SystemPlayer(decks[active].player))
    }
  }

  fun append(index: Int, id: String, epoch: Int, bytes: ByteArray): Boolean {
    val deck = deckAt(index) ?: return true
    return if (deck.id == id) deck.source?.queue?.append(epoch, bytes) ?: true else true
  }

  private fun item(id: String, uri: Uri): MediaItem = MediaItem.Builder().setMediaId(id).setUri(uri)
    .setMediaMetadata(mediaMetadata()).build()

  private fun text(key: String): String? = if (snapshot.isNull(key)) null else snapshot.optString(key).ifEmpty { null }
  private fun mediaMetadata(): MediaMetadata = MediaMetadata.Builder()
    .setTitle(text("title"))
    .setArtist(text("artist"))
    .setAlbumTitle(text("album"))
    .setArtworkUri(text("coverUrl")?.takeIf { it.startsWith("https://") }?.let(Uri::parse))
    .build()

  fun metadata(value: JSONObject) {
    // Timeline ticks come from the native player; replacing the media item every
    // five seconds would needlessly invalidate artwork and controller timelines.
    val changed = listOf("title", "artist", "album", "coverUrl", "canGoNext", "canGoPrevious").any { snapshot.opt(it) != value.opt(it) }
    snapshot = value
    if (!changed) return
    val player = decks[active].player
    player.currentMediaItem?.let { player.replaceMediaItem(player.currentMediaItemIndex, it.buildUpon().setMediaMetadata(mediaMetadata()).build()) }
  }

  private fun publish(index: Int) {
    if (!::decks.isInitialized) return
    AudioBridge.playback(decks.any(::playingOrBuffering))
    val deck = deckAt(index) ?: return
    if (deck.id.isEmpty()) return
    val player = deck.player
    AudioBridge.emit(JSONObject().put("type", "state").put("deck", index).put("id", deck.id)
      .put("position", player.currentPosition / 1000.0)
      .put("duration", if (player.duration > 0) player.duration / 1000.0 else 0)
      .put("buffered", player.bufferedPosition / 1000.0)
      .put("paused", !player.playWhenReady)
      .put("ready", player.playbackState == Player.STATE_READY && player.playbackSuppressionReason == Player.PLAYBACK_SUPPRESSION_REASON_NONE)
      .put("ended", player.playbackState == Player.STATE_ENDED))
  }

  private fun playingOrBuffering(deck: Deck): Boolean = deck.id.isNotEmpty() && deck.player.playWhenReady &&
    (deck.player.playbackState == Player.STATE_READY || deck.player.playbackState == Player.STATE_BUFFERING)

  private fun control(action: String, position: Double? = null) {
    AudioBridge.emit(JSONObject().put("type", "control").put("action", action).put("position", position))
  }

  /** System commands take the same permission-aware path as the UI, so a guest
   * cannot change playback locally by using a headset or lock-screen button. */
  private inner class SystemPlayer(player: Player) : ForwardingPlayer(player) {
    override fun play() = control("play")
    override fun pause() = control("pause")
    override fun setPlayWhenReady(value: Boolean) = control(if (value) "play" else "pause")
    override fun stop() = control("stop")
    override fun seekTo(positionMs: Long) = control("set-position", positionMs / 1000.0)
    override fun seekTo(mediaItemIndex: Int, positionMs: Long) = seekTo(positionMs)
    override fun seekToDefaultPosition() = control("set-position", 0.0)
    override fun seekToDefaultPosition(mediaItemIndex: Int) = seekToDefaultPosition()
    override fun seekToNext() = control("next")
    override fun seekToNextMediaItem() = control("next")
    override fun seekToPrevious() = control("previous")
    override fun seekToPreviousMediaItem() = control("previous")
    override fun seekForward() = control("seek-by", seekForwardIncrement / 1000.0)
    override fun seekBack() = control("seek-by", -seekBackIncrement / 1000.0)
    override fun hasNextMediaItem() = snapshot.optBoolean("canGoNext")
    override fun hasPreviousMediaItem() = snapshot.optBoolean("canGoPrevious")
    override fun isCommandAvailable(command: Int) = availableCommands.contains(command)
    override fun getAvailableCommands(): Player.Commands = super.getAvailableCommands().buildUpon()
      .remove(Player.COMMAND_SET_MEDIA_ITEM)
      .remove(Player.COMMAND_CHANGE_MEDIA_ITEMS)
      .remove(Player.COMMAND_SET_REPEAT_MODE)
      .remove(Player.COMMAND_SET_SHUFFLE_MODE)
      .remove(Player.COMMAND_SET_SPEED_AND_PITCH)
      .addIf(Player.COMMAND_SEEK_TO_NEXT, hasNextMediaItem())
      .addIf(Player.COMMAND_SEEK_TO_NEXT_MEDIA_ITEM, hasNextMediaItem())
      .addIf(Player.COMMAND_SEEK_TO_PREVIOUS, hasPreviousMediaItem())
      .addIf(Player.COMMAND_SEEK_TO_PREVIOUS_MEDIA_ITEM, hasPreviousMediaItem()).build()
  }

  private fun effects(action: String) {
    if (audioSession <= 0) return
    sendBroadcast(Intent(action).putExtra(AudioEffect.EXTRA_AUDIO_SESSION, audioSession)
      .putExtra(AudioEffect.EXTRA_PACKAGE_NAME, packageName).putExtra(AudioEffect.EXTRA_CONTENT_TYPE, AudioEffect.CONTENT_TYPE_MUSIC))
  }

  override fun onTaskRemoved(rootIntent: Intent?) {
    // The SABR producer and queue live in the activity. Explicitly removing the
    // task stops its service too; ordinary backgrounding/locking keeps playback.
    decks.forEach { it.player.pause() }
    releaseQueueFocus()
    wrappedPreviews.values.forEach { it.player.pause() }
    stopSelf()
  }

  override fun onDestroy() {
    AudioBridge.playback(false)
    AudioBridge.detachService(this)
    main.removeCallbacksAndMessages(null)
    releaseQueueFocus()
    effects(AudioEffect.ACTION_CLOSE_AUDIO_EFFECT_CONTROL_SESSION)
    decks.forEach { it.source?.queue?.restart(); it.player.release() }
    queueOutput?.release()
    wrappedPreviews.values.forEach { it.source?.queue?.restart(); it.player.release() }
    wrappedPreviews.clear()
    session?.release()
    session = null
    super.onDestroy()
  }
}
