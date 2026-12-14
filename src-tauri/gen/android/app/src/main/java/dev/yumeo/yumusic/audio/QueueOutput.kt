package dev.yumeo.yumusic.audio

import android.content.Context
import android.media.AudioFormat
import android.os.Handler
import android.os.HandlerThread
import android.os.Process
import androidx.media3.common.C
import androidx.media3.common.MimeTypes
import androidx.media3.common.audio.AudioProcessor
import androidx.media3.common.audio.ChannelMixingAudioProcessor
import androidx.media3.common.audio.ChannelMixingMatrix
import androidx.media3.common.audio.SonicAudioProcessor
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.DefaultLoadControl
import androidx.media3.exoplayer.DefaultRenderersFactory
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.audio.AudioOutput
import androidx.media3.exoplayer.audio.AudioOutputProvider
import androidx.media3.exoplayer.audio.AudioSink
import androidx.media3.exoplayer.audio.AudioTrackAudioOutputProvider
import androidx.media3.exoplayer.audio.DefaultAudioSink
import androidx.media3.exoplayer.audio.ForwardingAudioOutputProvider

/** Sonic clears its requested rate on reset, including between songs. */
@UnstableApi
internal class QueueResampler(private val sonic: SonicAudioProcessor = SonicAudioProcessor()) : AudioProcessor by sonic {
  override fun configure(inputAudioFormat: AudioProcessor.AudioFormat): AudioProcessor.AudioFormat {
    sonic.setOutputSampleRateHz(QueueMixer.RATE)
    return sonic.configure(inputAudioFormat)
  }

  // Kotlin delegation does not forward the Java interface's default methods.
  override fun flush(streamMetadata: AudioProcessor.StreamMetadata) = sonic.flush(streamMetadata)
}

/** Both Media3 renderers and the one hardware writer share a playback thread. */
@UnstableApi
internal class QueueOutput(context: Context, private val failed: (String) -> Unit) {
  private val thread = HandlerThread("YuMusic:Playback", Process.THREAD_PRIORITY_AUDIO).apply { start() }
  private val handler = Handler(thread.looper)
  private val platform = AudioTrackAudioOutputProvider.Builder(context).build()
  private var device: AudioOutput? = null
  private var mixer: QueueMixer? = null

  private val pump = object : Runnable {
    override fun run() {
      val current = mixer ?: return
      try {
        current.pump()
        if (current.running) handler.postDelayed(this, 10)
      } catch (error: AudioOutput.WriteException) {
        device?.release()
        device = null
        mixer = null
        failed(error.message ?: "Audio output failed")
      }
    }
  }

  private inner class Provider(val index: Int) : ForwardingAudioOutputProvider(platform) {
    override fun getFormatSupport(config: AudioOutputProvider.FormatConfig): AudioOutputProvider.FormatSupport =
      if (config.format.sampleMimeType == MimeTypes.AUDIO_RAW) super.getFormatSupport(config)
      else AudioOutputProvider.FormatSupport.UNSUPPORTED

    override fun getAudioOutput(config: AudioOutputProvider.OutputConfig): AudioOutput {
      check(config.sampleRate == QueueMixer.RATE && config.encoding == C.ENCODING_PCM_16BIT &&
        config.channelMask == AudioFormat.CHANNEL_OUT_STEREO)
      val shared = mixer ?: run {
        val output = super.getAudioOutput(config)
        device = output
        QueueMixer(output) {
          handler.removeCallbacks(pump)
          handler.post(pump)
        }.also { mixer = it }
      }
      return shared.input(index)
    }

    override fun release() {} // The service owns the provider and physical output.
  }

  fun player(context: Context, index: Int): ExoPlayer {
    val renderers = object : DefaultRenderersFactory(context) {
      override fun buildAudioSink(context: Context, enableFloatOutput: Boolean, enableAudioOutputPlaybackParams: Boolean): AudioSink {
        val stereo = ChannelMixingAudioProcessor().apply {
          for (channels in 1..2) putChannelMixingMatrix(ChannelMixingMatrix.createForConstantGain(channels, 2))
          for (channels in 3..6) putChannelMixingMatrix(ChannelMixingMatrix.createForConstantPower(channels, 2))
        }
        return DefaultAudioSink.Builder(context)
          .setAudioProcessors(arrayOf(stereo, QueueResampler()))
          .setAudioOutputProvider(Provider(index))
          .build()
      }
    }
    return ExoPlayer.Builder(context, renderers)
      .setPlaybackLooper(thread.looper)
      .setLoadControl(DefaultLoadControl.Builder().setBufferDurationsMs(15000, 45000, 500, 1000).build())
      .build()
  }

  fun transition(from: Int, to: Int, durationMs: Long, remainingMs: Long, speed: Float, finish: (Boolean) -> Unit) {
    handler.post {
      val current = mixer
      if (current == null) finish(false)
      else current.transition(from, to, durationMs, remainingMs, speed, finish)
    }
  }

  fun cancel() { handler.post { mixer?.cancel() } }

  fun release() {
    handler.post {
      handler.removeCallbacks(pump)
      device?.release()
      platform.release()
      thread.quitSafely()
    }
  }
}
