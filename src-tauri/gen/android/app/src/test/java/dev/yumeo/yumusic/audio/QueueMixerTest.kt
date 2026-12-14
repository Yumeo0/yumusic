package dev.yumeo.yumusic.audio

import androidx.media3.common.C
import androidx.media3.common.audio.AudioProcessor
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.audio.AudioOutput
import java.lang.reflect.Proxy
import java.nio.ByteBuffer
import java.nio.ByteOrder
import org.junit.Assert.*
import org.junit.Test

@UnstableApi
class QueueMixerTest {
  private val rate = QueueMixer.RATE
  @Test fun resamplerFlushesAndReconfiguresWhenDecksAreReused() {
    val processor = QueueResampler()
    for (sampleRate in listOf(48000, 44100, 48000, 44100)) {
      val format = processor.configure(AudioProcessor.AudioFormat(sampleRate, 2, C.ENCODING_PCM_16BIT))
      processor.flush(AudioProcessor.StreamMetadata.DEFAULT)
      assertEquals(sampleRate != rate, processor.isActive)
      if (processor.isActive) {
        assertEquals(rate, format.sampleRate)
        processor.queueInput(tone(sampleRate, 100, -100))
        processor.queueEndOfStream()
        assertEquals(rate.toDouble(), processor.output.remaining() / 4.0, 2.0)
      }
      processor.reset()
    }
  }
  private fun buffer(frames: Int) = ByteBuffer.allocateDirect(frames * 4).order(ByteOrder.nativeOrder())
  private fun tone(frames: Int, left: Int, right: Int): ByteBuffer {
    val data = buffer(frames)
    repeat(frames) { data.putShort(left.toShort()).putShort(right.toShort()) }
    data.flip()
    return data
  }

  // Keep the hardware clock independent of the number of frames accepted.
  private inner class Device {
    val data = buffer(rate * 10)
    var played = 0
    var limit = Int.MAX_VALUE
    var volume = 1f
    var pauses = 0
    var flushes = 0
    val frames get() = data.position() / 4
    val output = Proxy.newProxyInstance(javaClass.classLoader, arrayOf(AudioOutput::class.java)) { _, method, args ->
      when (method.name) {
        "getPositionUs" -> played * 1000000L / rate
        "setVolume" -> { volume = args[0] as Float; null }
        "play" -> null
        "pause" -> { pauses++; null }
        "flush" -> { flushes++; data.clear(); played = 0; null }
        "write" -> {
          val input = args[0] as ByteBuffer
          repeat(minOf(input.remaining() / 4, limit)) { data.putInt(input.int) }
          !input.hasRemaining()
        }
        else -> error("Unexpected hardware operation: ${method.name}")
      }
    } as AudioOutput
  }

  @Test fun oneClockMixesStereoFramesAcrossPartialWritesWithoutTouchingHardwareVolume() {
    val device = Device()
    val mixer = QueueMixer(device.output)
    val a = mixer.input(0)
    val b = mixer.input(1)
    a.setVolume(0.8f)
    a.write(tone(rate * 2, 10000, 0), 1, 0)
    a.stop()
    a.play()
    b.setVolume(0f)
    b.write(tone(rate * 2, 0, 10000), 1, 0)
    assertEquals(0.8f, device.volume, 0f)
    assertEquals(0, device.frames)
    var completed = false
    mixer.transition(0, 1, 1000, 2000, 1f) { completed = it }
    b.setVolume(0.8f)
    b.play()
    device.limit = 73
    repeat(2200) { mixer.pump() }
    assertEquals(rate * 3, device.frames)
    assertFalse("Do not promote a song just because the audio was queued", completed)
    assertEquals(0L, b.positionUs)
    for (frame in 0 until device.frames step 53) {
      val l = device.data.getShort(frame * 4).toInt()
      val r = device.data.getShort(frame * 4 + 2).toInt()
      assertEquals(1.0, (l*l + r*r) / 100000000.0, 0.0002)
      if (frame < rate) assertEquals(0, r)
      if (frame >= 2 * rate) assertEquals(0, l)
    }
    device.played = 2 * rate
    mixer.pump()
    assertTrue(completed)
    assertEquals(2000000L, a.positionUs)
    assertEquals(1000000L, b.positionUs)
    a.pause()
    a.release()
    assertEquals(0, device.flushes)
    assertEquals(0, device.pauses)
    assertEquals(0.8f, device.volume, 0f)
    b.release()
    assertEquals(1, device.flushes)
  }

  @Test fun confirmedQuietTailMovesTheFadeEarlierWithoutSkippingTheNextIntro() {
    val device = Device()
    val mixer = QueueMixer(device.output)
    val a = mixer.input(0)
    val b = mixer.input(1)
    a.write(tone(rate * 3, 9000, 0), 1, 0)
    a.write(tone(rate * 2, 12, 12), 1, 0)
    a.stop()
    a.play()
    b.write(tone(rate * 3, 0, 9000), 1, 0)
    mixer.transition(0, 1, 3000, 5300, 1f) {}
    b.play()
    mixer.pump()
    assertEquals(rate * 3, device.frames)
    assertEquals(6364.0, device.data.getShort(rate * 6 + 2).toDouble(), 2.0)
    assertEquals(9000, device.data.getShort(device.data.position() - 2).toInt())
  }

  @Test fun cancelledPreloadAndSeekNeverLeakQueuedSamples() {
    val device = Device()
    val mixer = QueueMixer(device.output)
    val a = mixer.input(0)
    val b = mixer.input(1)
    a.write(tone(rate, 4000, 0), 1, 0)
    a.play()
    b.write(tone(rate, 0, 8000), 1, 0)
    mixer.transition(0, 1, 500, 1000, 1f) { fail("Stale completion") }
    b.play()
    mixer.cancel()
    b.release()
    device.limit = 0
    mixer.pump()
    a.release()
    val fresh = mixer.input(0)
    fresh.write(tone(100, 10, 20), 1, 0)
    fresh.play()
    device.limit = 500
    mixer.pump()
    assertEquals(100, device.frames)
    assertEquals(10, device.data.getShort(0).toInt())
    assertEquals(20, device.data.getShort(2).toInt())
  }

  @Test fun naturalHandoverPreservesEveryFrameIncludingSilence() {
    val device = Device()
    val mixer = QueueMixer(device.output)
    val a = mixer.input(0)
    val b = mixer.input(1)
    a.write(tone(rate, 0, 0), 1, 0)
    a.play()
    a.stop()
    mixer.pump()
    device.played = rate
    a.pause()
    b.write(tone(rate, 1000, 1000), 1, 0)
    var done = false
    mixer.transition(0, 1, 0, 0, 1f) { done = it }
    b.play()
    mixer.pump()
    mixer.pump()
    assertTrue(done)
    assertEquals(rate * 2, device.frames)
    assertEquals(1000, device.data.getShort(rate * 4).toInt())
  }

  @Test fun manualSkipUsesThePreparedInputFromItsFirstFrame() {
    val device = Device()
    val mixer = QueueMixer(device.output)
    val a = mixer.input(0)
    val b = mixer.input(1)
    a.write(tone(rate, 4000, 4000), 1, 0)
    a.play()
    b.write(tone(rate, 500, -500), 1, 0)
    device.limit = 100
    mixer.pump()
    assertEquals(0L, b.positionUs)
    a.pause()
    a.release()
    b.play()
    device.limit = Int.MAX_VALUE
    mixer.pump()
    assertEquals(rate, device.frames)
    assertEquals(500, device.data.getShort(0).toInt())
    assertEquals(-500, device.data.getShort(2).toInt())
    device.played = rate / 2
    assertEquals(500000L, b.positionUs)
  }

  @Test fun fullInputResumesAcrossTheRingBoundaryAndLoudPeaksDoNotWrap() {
    val device = Device()
    val mixer = QueueMixer(device.output)
    val a = mixer.input(0)
    val b = mixer.input(1)
    val source = tone(rate * 7, 30000, -30000)
    assertFalse(a.write(source, 1, 0))
    a.play()
    mixer.pump()
    assertTrue(a.write(source, 1, 0))
    a.stop()
    b.write(tone(rate, 30000, -30000), 1, 0)
    mixer.transition(0, 1, 1000, 1000, 1f) {}
    b.play()
    mixer.pump()
    assertEquals(rate * 7, device.frames)
    val middle = (rate * 6 + rate / 2) * 4
    assertEquals(32767, device.data.getShort(middle).toInt())
    assertEquals(-32768, device.data.getShort(middle + 2).toInt())
  }
}
