package dev.yumeo.yumusic.audio

import android.content.Intent
import android.media.AudioManager
import android.media.audiofx.AudioEffect
import android.os.Handler
import android.os.Looper
import androidx.media3.common.C
import androidx.media3.common.Player
import androidx.media3.common.audio.AudioManagerCompat
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.RenderersFactory
import androidx.media3.test.utils.FakeRenderer
import java.io.File
import java.time.Duration
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.android.controller.ServiceController
import org.robolectric.annotation.Config

@UnstableApi
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class PlaybackServiceTest {
  @Test fun fadeSmoothsSparsePlaybackPositionsWithoutRunningThroughAStall() {
    val fade = PlaybackService.Crossfade(0, 1, 3000)
    fun tick(now: Long, position: Long, speed: Float = 1f) {
      fade.advance(position, 20000, false, speed, now)
    }
    tick(0, 18000)
    tick(100, 18000)
    assertEquals(0.05, fade.progress, 0.0001)
    tick(500, 18000)
    assertEquals("Bound progress when the player clock stalls", 0.125, fade.progress, 0.0001)
    fade.suspendClock()
    tick(2100, 18250)
    assertEquals("Buffering must not count toward the fade", 0.125, fade.progress, 0.0001)
    tick(2200, 18250, 2f)
    assertEquals(0.225, fade.progress, 0.0001)
    tick(2250, 19100)
    assertEquals("Catch up to actual playback", 0.55, fade.progress, 0.0001)
    tick(2300, 19000)
    assertTrue(fade.progress >= 0.55)
    fade.advance(20000, 20000, true, 1f, 2400)
    assertEquals(1.0, fade.progress, 0.0)
  }

  @Test fun manualSkipsKeepFocusAndTheEffectsSessionWhileLoadingTheNextSong() {
    val players = mutableListOf<ExoPlayer>()
    val controller = ServiceController.of(PlaybackService { context ->
      ExoPlayer.Builder(context).build().also { players.add(it) }
    }, null).create()
    val service = controller.get()
    val audio = shadowOf(AudioManagerCompat.getAudioManager(service))
    val main = shadowOf(Looper.getMainLooper())
    fun load(id: String, deck: Int = 0, play: Boolean = true) = service.command(JSONObject()
      .put("op", "load").put("id", id).put("deck", deck).put("mime", "audio/webm").put("autoPlay", play))
    fun skip(id: String, deck: Int = 0) = service.command(JSONObject()
      .put("op", "stop").put("id", id).put("deck", deck).put("replacing", true))
    try {
      load("first")
      val focus = audio.lastAudioFocusRequest
      skip("first")
      focus.listener.onAudioFocusChange(AudioManager.AUDIOFOCUS_LOSS_TRANSIENT)
      main.idleFor(Duration.ofSeconds(1))
      load("second")
      assertFalse("A call interrupted the skip", players[0].playWhenReady)
      focus.listener.onAudioFocusChange(AudioManager.AUDIOFOCUS_GAIN)
      main.idleFor(Duration.ofSeconds(6))
      assertTrue(players[0].playWhenReady)
      assertSame(focus, audio.lastAudioFocusRequest)
      assertNull(audio.lastAbandonedAudioFocusRequest)

      // Skipping to an existing preload sends stop and then play on the other deck.
      load("third", 1, play = false)
      service.command(JSONObject().put("op", "stop").put("id", "second"))
      service.command(JSONObject().put("op", "play").put("deck", 1).put("id", "third"))
      assertTrue(players[1].playWhenReady)
      assertSame(focus, audio.lastAudioFocusRequest)
      assertNull(audio.lastAbandonedAudioFocusRequest)
      val effects = shadowOf(RuntimeEnvironment.getApplication()).broadcastIntents
        .filter { it.action == AudioEffect.ACTION_OPEN_AUDIO_EFFECT_CONTROL_SESSION }
      val sessionId = effects.single().getIntExtra(AudioEffect.EXTRA_AUDIO_SESSION, 0)
      assertTrue(sessionId > 0)
      assertTrue(players.all { it.audioSessionId == sessionId })

      skip("third", 1)
      main.idleFor(Duration.ofSeconds(6))
      assertSame("A failed skip must release focus", focus.audioFocusRequest, audio.lastAbandonedAudioFocusRequest)
    } finally { controller.destroy() }
  }

  @Test fun queueFocusFollowsPlaybackIntentAndIgnoresOldCallbacks() {
    val controller = Robolectric.buildService(PlaybackService::class.java).create()
    val service = controller.get()
    val player = service.sessions.single().player
    val audio = shadowOf(AudioManagerCompat.getAudioManager(service))
    fun command(op: String) = service.command(JSONObject().put("op", op).put("id", "queue"))
    try {
      service.command(JSONObject().put("op", "load").put("id", "queue").put("mime", "audio/mp4").put("volume", 0.8))
      assertNull("Preloading should not take focus", audio.lastAudioFocusRequest)
      audio.setNextFocusRequestResponse(AudioManager.AUDIOFOCUS_REQUEST_FAILED)
      command("play")
      assertFalse(player.playWhenReady)
      audio.setNextFocusRequestResponse(AudioManager.AUDIOFOCUS_REQUEST_GRANTED)
      command("play")
      assertTrue(player.playWhenReady)
      val first = audio.lastAudioFocusRequest
      first.listener.onAudioFocusChange(AudioManager.AUDIOFOCUS_LOSS_TRANSIENT)
      assertFalse(player.playWhenReady)
      first.listener.onAudioFocusChange(AudioManager.AUDIOFOCUS_GAIN)
      assertTrue(player.playWhenReady)

      first.listener.onAudioFocusChange(AudioManager.AUDIOFOCUS_LOSS_TRANSIENT)
      command("pause")
      assertSame(first.audioFocusRequest, audio.lastAbandonedAudioFocusRequest)
      first.listener.onAudioFocusChange(AudioManager.AUDIOFOCUS_GAIN)
      assertFalse("A manual pause cancels automatic resume", player.playWhenReady)

      command("play")
      val second = audio.lastAudioFocusRequest
      first.listener.onAudioFocusChange(AudioManager.AUDIOFOCUS_LOSS_TRANSIENT_CAN_DUCK)
      assertEquals("Stale callbacks cannot duck new playback", 0.8f, player.volume, 0f)
      second.listener.onAudioFocusChange(AudioManager.AUDIOFOCUS_LOSS)
      second.listener.onAudioFocusChange(AudioManager.AUDIOFOCUS_GAIN)
      assertFalse("Permanent focus loss must not resume", player.playWhenReady)
      command("play")
      command("stop")
      assertSame(audio.lastAudioFocusRequest.audioFocusRequest, audio.lastAbandonedAudioFocusRequest)
    } finally { controller.destroy() }
  }

  @Test fun disconnectDuringAnInterruptionCancelsAutomaticResume() {
    val controller = Robolectric.buildService(PlaybackService::class.java).create()
    val service = controller.get()
    try {
      val player = service.sessions.single().player
      val audio = shadowOf(AudioManagerCompat.getAudioManager(service))
      service.command(JSONObject().put("op", "load").put("id", "queue").put("mime", "audio/mp4").put("autoPlay", true))
      val focus = audio.lastAudioFocusRequest
      focus.listener.onAudioFocusChange(AudioManager.AUDIOFOCUS_LOSS_TRANSIENT)
      service.sendBroadcast(Intent(AudioManager.ACTION_AUDIO_BECOMING_NOISY))
      shadowOf(Looper.getMainLooper()).idle()
      assertSame(focus.audioFocusRequest, audio.lastAbandonedAudioFocusRequest)
      focus.listener.onAudioFocusChange(AudioManager.AUDIOFOCUS_GAIN)
      assertFalse(player.playWhenReady)
    } finally { controller.destroy() }
  }

  @Test fun wrappedPreviewsPreloadIndependentlyAndKeepTheMainMediaSession() {
    val players = mutableListOf<ExoPlayer>()
    val controller = ServiceController.of(PlaybackService { context ->
      ExoPlayer.Builder(context).build().also { players.add(it) }
    }, null).create()
    val service = controller.get()
    try {
      val session = service.sessions.single()
      val main = session.player
      assertEquals(2, players.size)
      service.command(JSONObject().put("op", "load").put("deck", 2).put("id", "preview")
        .put("mime", "audio/mp4").put("duration", 20))
      assertEquals(3, players.size)
      service.command(JSONObject().put("op", "play").put("deck", 2).put("id", "preview"))
      assertTrue(players[2].playWhenReady)
      service.command(JSONObject().put("op", "load").put("deck", 3).put("id", "upcoming")
        .put("mime", "audio/mp4").put("duration", 20).put("previewEnd", 12))
      assertEquals(4, players.size)
      assertTrue(players[2].playWhenReady)
      assertFalse(players[3].playWhenReady)
      assertSame(main, session.player)
      service.command(JSONObject().put("op", "stop").put("deck", 2).put("id", "preview"))
      service.command(JSONObject().put("op", "play").put("deck", 3).put("id", "upcoming"))
      assertEquals(4, players.size)
      assertTrue(players[3].playWhenReady)
      service.command(JSONObject().put("op", "load").put("deck", 2).put("id", "another-preview")
        .put("mime", "audio/mp4").put("duration", 20))
      assertEquals(5, players.size)
      service.command(JSONObject().put("op", "stop").put("deck", 2).put("id", "preview"))
      service.command(JSONObject().put("op", "play").put("deck", 2).put("id", "another-preview"))
      assertTrue(players[4].playWhenReady)
      assertSame(main, session.player)
    } finally { controller.destroy() }
  }

  @Test fun wrappedPlaybackRequiresTheActivityAndScreenWhileRegularPlaybackCanContinue() {
    val players = mutableListOf<ExoPlayer>()
    val controller = ServiceController.of(PlaybackService { context ->
      ExoPlayer.Builder(context).build().also { players.add(it) }
    }, null).create()
    val service = controller.get()
    fun load(deck: Int, autoPlay: Boolean = false) = service.command(JSONObject()
      .put("op", "load").put("deck", deck).put("id", "track-$deck")
      .put("mime", "audio/mp4").put("duration", 20).put("autoPlay", autoPlay))
    fun play(deck: Int) = service.command(JSONObject()
      .put("op", "play").put("deck", deck).put("id", "track-$deck"))
    try {
      load(2, autoPlay = true)
      load(3)
      service.command(JSONObject().put("op", "crossfade").put("deck", 2).put("id", "track-2")
        .put("nextDeck", 3).put("nextId", "track-3").put("seconds", 1.0))
      assertTrue(players[2].playWhenReady)
      assertTrue(players[3].playWhenReady)

      AudioBridge.hostPaused()
      assertFalse(players[2].playWhenReady)
      assertFalse(players[3].playWhenReady)
      play(2)
      assertFalse(players[2].playWhenReady)

      AudioBridge.hostResumed()
      AudioBridge.setWrappedShareVisible(true)
      play(2)
      AudioBridge.hostPaused()
      assertTrue("The share sheet leaves Wrapped playing", players[2].playWhenReady)
      AudioBridge.screenInteractive(false)
      assertFalse("The screen turning off wins over the share sheet", players[2].playWhenReady)
      AudioBridge.screenInteractive(true)
      play(2)
      assertTrue(players[2].playWhenReady)
      AudioBridge.setWrappedShareVisible(false)
      assertFalse("Leaving the share sheet's task stops Wrapped", players[2].playWhenReady)

      AudioBridge.screenInteractive(false)
      AudioBridge.hostResumed()
      load(3, autoPlay = true)
      play(2)
      assertFalse(players[2].playWhenReady)
      assertFalse(players[3].playWhenReady)

      AudioBridge.screenInteractive(true)
      play(3)
      assertTrue(players[3].playWhenReady)
      AudioBridge.screenInteractive(false)
      assertFalse(players[3].playWhenReady)

      load(0, autoPlay = true)
      AudioBridge.hostPaused()
      assertTrue(players[0].playWhenReady)
    } finally {
      controller.destroy()
      AudioBridge.screenInteractive(true)
      AudioBridge.hostResumed()
    }
  }

  @Test fun crossfadeWaitsForPlaybackAndKeepsTheOutgoingSessionThroughTheRamp() {
    val players = mutableListOf<ExoPlayer>()
    val renderers = RenderersFactory { _, _, _, _, _ -> arrayOf(FakeRenderer(C.TRACK_TYPE_AUDIO)) }
    val controller = ServiceController.of(PlaybackService { context ->
      ExoPlayer.Builder(context, renderers).build().also { players.add(it) }
    }, null).create()
    val service = controller.get()
    try {
      val session = service.sessions.single()
      val outgoing = session.player
      val incoming = players[1]
      val file = File(service.cacheDir, "crossfade.m4a")
      file.writeBytes(javaClass.getResourceAsStream("/audio/fragmented.m4a")!!.readBytes())
      service.command(JSONObject().put("op", "load").put("deck", 0).put("id", "outgoing")
        .put("path", file.absolutePath).put("duration", 20).put("volume", 0.8).put("autoPlay", true))

      val looper = shadowOf(Looper.getMainLooper())
      fun awaitPlayback(predicate: () -> Boolean) {
        val deadline = System.nanoTime() + 5_000_000_000
        while (!predicate() && System.nanoTime() < deadline) {
          looper.idleFor(Duration.ofMillis(10))
          Thread.sleep(5)
        }
        assertTrue("Expected playback state was not reached", predicate())
      }

      fun startFade(nextId: String) = service.command(JSONObject().put("op", "crossfade")
        .put("deck", 0).put("id", "outgoing").put("nextDeck", 1).put("nextId", nextId).put("seconds", 1.0))

      val audio = shadowOf(AudioManagerCompat.getAudioManager(service))
      awaitPlayback { outgoing.isPlaying && audio.lastAudioFocusRequest != null }
      val focus = audio.lastAudioFocusRequest
      fun assertUninterruptedFocus() {
        // Focus changes run on each player's playback thread.
        val drained = CountDownLatch(players.size)
        players.forEach { Handler(it.playbackLooper).post { drained.countDown() } }
        assertTrue(drained.await(5, TimeUnit.SECONDS))
        assertNull("Handoff abandoned audio focus", audio.lastAbandonedAudioFocusRequest)
        assertSame("Handoff requested focus again", focus, audio.lastAudioFocusRequest)
      }
      service.command(JSONObject().put("op", "load").put("deck", 1).put("id", "buffering").put("mime", "audio/mp4"))
      startFade("buffering")
      looper.idleFor(Duration.ofMillis(100))
      assertEquals(0.8f, outgoing.volume, 0f)
      assertEquals(0f, incoming.volume, 0f)
      assertSame(outgoing, session.player)
      service.command(JSONObject().put("op", "stop").put("deck", 1).put("id", "buffering"))

      service.command(JSONObject().put("op", "load").put("deck", 1).put("id", "incoming")
        .put("path", file.absolutePath).put("duration", 20).put("volume", 0.25))
      startFade("incoming")
      awaitPlayback { incoming.isPlaying }
      val playingPosition = outgoing.currentPosition
      awaitPlayback { outgoing.currentPosition >= playingPosition + 400 }
      assertEquals("Keep the outgoing volume until audio output starts", 0.8f, outgoing.volume, 0f)
      assertEquals(0f, incoming.volume, 0f)
      incoming.analyticsCollector.onAudioPositionAdvancing(System.currentTimeMillis())
      awaitPlayback { outgoing.volume in 0.2f..0.6f }
      assertSame(outgoing, session.player)
      assertEquals(0.64f, outgoing.volume * outgoing.volume + incoming.volume * incoming.volume, 0.0001f)
      focus.listener.onAudioFocusChange(AudioManager.AUDIOFOCUS_LOSS_TRANSIENT_CAN_DUCK)
      assertEquals(0.0256f, outgoing.volume * outgoing.volume + incoming.volume * incoming.volume, 0.0001f)
      awaitPlayback { outgoing.volume == 0f }
      service.command(JSONObject().put("op", "stop").put("deck", 0).put("id", "outgoing"))
      assertEquals("incoming", session.player.currentMediaItem!!.mediaId)
      assertEquals(0.16f, session.player.volume, 0.0001f)
      focus.listener.onAudioFocusChange(AudioManager.AUDIOFOCUS_GAIN)
      assertEquals(0.8f, session.player.volume, 0f)
      assertTrue(session.player.playWhenReady)
      assertUninterruptedFocus()

      // A timer can keep the preload and request a handover at the exact end.
      val natural = players[0]
      service.command(JSONObject().put("op", "load").put("deck", 0).put("id", "natural")
        .put("path", file.absolutePath).put("duration", 20).put("volume", 0.25))
      awaitPlayback { natural.playbackState == Player.STATE_READY }
      val handover = JSONObject().put("op", "crossfade").put("deck", 1).put("id", "incoming")
        .put("nextDeck", 0).put("nextId", "natural").put("seconds", 0)
      service.command(handover)
      looper.idleFor(Duration.ofMillis(100))
      assertFalse(natural.playWhenReady)
      assertEquals(0.8f, incoming.volume, 0f)

      service.command(JSONObject().put("op", "seek").put("deck", 1).put("id", "incoming").put("value", 20))
      awaitPlayback { incoming.playbackState == Player.STATE_ENDED }
      service.command(handover)
      awaitPlayback { natural.isPlaying }
      natural.analyticsCollector.onAudioPositionAdvancing(System.currentTimeMillis())
      awaitPlayback { natural.isPlaying && natural.volume == 0.8f }
      service.command(JSONObject().put("op", "stop").put("deck", 1).put("id", "incoming"))
      assertEquals("natural", session.player.currentMediaItem!!.mediaId)
      assertTrue(session.player.isPlaying)
      looper.idleFor(Duration.ofSeconds(6))
      assertUninterruptedFocus()

      service.command(JSONObject().put("op", "seek").put("deck", 0).put("id", "natural").put("value", 20))
      awaitPlayback { natural.playbackState == Player.STATE_ENDED }
      looper.idleFor(Duration.ofSeconds(6))
      assertSame("The end of the queue releases focus", focus.audioFocusRequest, audio.lastAbandonedAudioFocusRequest)
      assertFalse(natural.playWhenReady)
      val mainPlayer = session.player
      service.command(JSONObject().put("op", "load").put("deck", 2).put("id", "story-a")
        .put("path", file.absolutePath).put("duration", 20).put("volume", 0.8).put("autoPlay", true))
      service.command(JSONObject().put("op", "load").put("deck", 3).put("id", "story-b")
        .put("path", file.absolutePath).put("duration", 20).put("volume", 0.8))
      awaitPlayback { players[2].isPlaying && players[3].playbackState == Player.STATE_READY }
      service.command(JSONObject().put("op", "crossfade").put("deck", 2).put("id", "story-a")
        .put("nextDeck", 3).put("nextId", "story-b").put("seconds", 1.0))
      awaitPlayback { players[3].isPlaying }
      players[3].analyticsCollector.onAudioPositionAdvancing(System.currentTimeMillis())
      awaitPlayback { players[2].volume in 0.2f..0.6f }
      assertEquals(0.64f, players[2].volume * players[2].volume + players[3].volume * players[3].volume, 0.0001f)
      awaitPlayback { players[2].volume == 0f }
      service.command(JSONObject().put("op", "stop").put("deck", 2).put("id", "story-a"))
      assertTrue(players[3].isPlaying)
      assertEquals(0.8f, players[3].volume, 0f)
      assertSame(mainPlayer, session.player)
    } finally { controller.destroy() }
  }

  @Test fun sessionAdvertisesQueueControlsAndAnnouncesItsEffectsSession() {
    val controller = Robolectric.buildService(PlaybackService::class.java).create()
    val service = controller.get()
    try {
      // JNI playback has no bound controller to register this session for us.
      // An unregistered session never enters foreground and Android stops it.
      val session = service.sessions.single()
      AudioBridge.metadata(JSONObject().put("canGoNext", true).put("canGoPrevious", false).toString())
      assertTrue(session.player.isCommandAvailable(Player.COMMAND_SEEK_TO_NEXT_MEDIA_ITEM))
      assertFalse(session.player.isCommandAvailable(Player.COMMAND_SEEK_TO_PREVIOUS_MEDIA_ITEM))
      // System play requests follow the UI's room permissions.
      session.player.play()
      assertFalse(session.player.playWhenReady)
	  val file = File(service.cacheDir, "native-audio-test.m4a")
	  file.writeBytes(javaClass.getResourceAsStream("/audio/fragmented.m4a")!!.readBytes())
	  service.metadata(JSONObject().put("title", "Downloaded track").put("artist", "Artist"))
	  service.command(JSONObject().put("op", "load").put("deck", 0).put("id", "local-track").put("path", file.absolutePath))
      val sessionPlayer = session.player
      service.command(JSONObject().put("op", "play").put("deck", 0).put("id", "local-track"))
      assertSame("Repeated play must not rebuild the controller player", sessionPlayer, session.player)
	  assertEquals("Downloaded track", session.player.mediaMetadata.title.toString())
	  service.command(JSONObject().put("op", "stop").put("deck", 0).put("id", "old-track"))
	  assertEquals("local-track", session.player.currentMediaItem!!.mediaId)
	  service.command(JSONObject().put("op", "stop").put("deck", 0).put("id", "local-track"))
	  assertEquals(0, session.player.mediaItemCount)
      val effects = shadowOf(RuntimeEnvironment.getApplication()).broadcastIntents.filter { it.action == AudioEffect.ACTION_OPEN_AUDIO_EFFECT_CONTROL_SESSION }
      assertEquals(1, effects.size)
      assertTrue(effects.single().getIntExtra(AudioEffect.EXTRA_AUDIO_SESSION, 0) > 0)
    } finally { controller.destroy() }
    assertTrue(shadowOf(RuntimeEnvironment.getApplication()).broadcastIntents.any { it.action == AudioEffect.ACTION_CLOSE_AUDIO_EFFECT_CONTROL_SESSION })
  }
}
