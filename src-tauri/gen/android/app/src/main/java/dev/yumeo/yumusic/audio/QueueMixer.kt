package dev.yumeo.yumusic.audio

import androidx.media3.common.C
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.audio.AudioOutput
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.roundToInt
import kotlin.math.sin

/**
 * Two Media3 decoder inputs, one continuously clocked stereo output. All methods
 * run on the same playback looper. Decoding the preload never touches the device.
 */
@UnstableApi
internal class QueueMixer(private val output: AudioOutput, private val wake: () -> Unit = {}) {
  companion object {
    const val RATE = 48000
    private const val BYTES = 4 // one stereo frame of signed 16-bit PCM
    private const val BLOCK = RATE / 100
    private const val CAPACITY = RATE * 6
  }

  private val inputs = arrayOfNulls<Input>(2)
  private var active: Input? = null
  private var fade: Fade? = null
  private val block = ByteBuffer.allocateDirect(BLOCK * BYTES).order(ByteOrder.nativeOrder()).apply { limit(0) }
  private var generated = 0L
  var running = false
    private set

  private class Fade(
    val from: Input,
    val to: Input,
    val requested: Int,
    val estimatedEnd: Long,
    val finish: (Boolean) -> Unit,
  ) {
    var quiet: Int? = null
    var length = 0
    var mixed = 0
    var end: Long? = null
  }

  fun input(index: Int): AudioOutput = Input(index).also { inputs[index] = it }

  fun transition(from: Int, to: Int, durationMs: Long, remainingMs: Long, speed: Float, finish: (Boolean) -> Unit) {
    val old = inputs[from]
    val next = inputs[to]
    if (old == null || next == null || active !== old) return finish(false)
    fun frames(ms: Long) = (ms * (RATE / 1000) / speed).roundToInt().coerceAtLeast(0)
    fade = Fade(old, next, frames(durationMs), played() + frames(remainingMs), finish)
  }

  fun cancel() {
    val f = fade ?: return
    fade = null
    active = f.from
    updatePlayback()
  }

  private fun played() = (output.positionUs * RATE + 500000) / 1000000

  private fun updatePlayback() {
    val current = active
    if (current != null) output.setVolume(current.gain)
    val play = current?.playing == true || (fade?.to?.playing == true && current?.eos == true)
    if (running == play) return
    running = play
    if (play) {
      output.play()
      wake()
    } else output.pause()
  }

  // Keep partly written blocks intact. A nonblocking AudioTrack write may
  // consume any number of frames, including zero.
  fun pump() {
    val f = fade
    val end = f?.end
    if (end != null && played() >= end) {
      fade = null
      f.finish(true)
    }
    while (running) {
      if (!block.hasRemaining()) {
        block.clear()
        render()
        block.flip()
        if (!block.hasRemaining()) break
        generated += block.remaining() / BYTES
      }
      if (!output.write(block, 1, C.TIME_UNSET)) break
    }
  }

  private fun render() {
    val current = active ?: return
    val f = fade
    if (f == null || f.end != null) {
      current.copy(BLOCK)
      return
    }
    val old = f.from
    val next = f.to
    if (!next.playing || next.size == 0) {
      if (f.mixed == 0) old.copy(BLOCK)
      return
    }
    if (f.mixed == 0) {
      // The decoder can see the actual end several seconds ahead. For a
      // longer fade, use the media timeline until the last buffer arrives.
      val remaining = if (old.eos) {
        val quiet = f.quiet ?: old.quietTail().also { f.quiet = it }
        old.size - quiet
      } else (f.estimatedEnd - generated).coerceAtLeast(0).toInt()
      if (remaining > f.requested) {
        old.copy(minOf(BLOCK, remaining - f.requested))
        return
      }
      f.length = minOf(f.requested, remaining)
      if (next.eos) f.length = minOf(f.length, next.size)
    }
    if (old.eos) f.length = minOf(f.length, f.mixed + old.size)
    val count = minOf(BLOCK, old.size, next.size, f.length - f.mixed)
    if (count > 0) {
      old.begin()
      next.begin()
      repeat(count) {
        val angle = ++f.mixed * (PI / 2) / f.length
        val a = cos(angle)
        val b = sin(angle)
        repeat(2) {
          val value = old.sample() * a + next.sample() * b
          block.putShort(value.roundToInt().coerceIn(-32768, 32767).toShort())
        }
      }
      old.consumed(count)
      next.consumed(count)
    }
    if (f.mixed == f.length) {
      f.end = generated + count
      active = next
      updatePlayback()
      if (count == 0) next.copy(BLOCK)
    }
  }

  private inner class Input(val index: Int) : AudioOutput by output {
    private val pcm = ByteBuffer.allocateDirect(CAPACITY * BYTES).order(ByteOrder.nativeOrder())
    private val listeners = mutableSetOf<AudioOutput.Listener>()
    private var head = 0
    private var origin = -1L
    private var submitted = 0L
    private var advancing = false
    var size = 0
    var gain = 1f
    var playing = false
    var eos = false

    override fun addListener(listener: AudioOutput.Listener) { listeners.add(listener) }
    override fun removeListener(listener: AudioOutput.Listener) { listeners.remove(listener) }
    override fun setVolume(volume: Float) {
      gain = volume
      if (active === this) output.setVolume(volume)
    }

    override fun play() {
      playing = true
      if (active == null) active = this
      updatePlayback()
    }

    override fun pause() {
      playing = false
      advancing = false
      updatePlayback()
    }

    override fun write(buffer: ByteBuffer, encodedAccessUnitCount: Int, presentationTimeUs: Long): Boolean {
      while (buffer.hasRemaining() && size < CAPACITY) {
        val tail = (head + size) % CAPACITY
        val count = minOf(buffer.remaining() / BYTES, CAPACITY - tail, CAPACITY - size)
        if (count == 0) break
        val limit = buffer.limit()
        buffer.limit(buffer.position() + count * BYTES)
        pcm.position(tail * BYTES)
        pcm.put(buffer)
        buffer.limit(limit)
        size += count
      }
      return !buffer.hasRemaining()
    }

    fun begin() {
      if (origin < 0) origin = generated
      pcm.position(head * BYTES)
    }

    fun sample(): Short {
      if (!pcm.hasRemaining()) pcm.rewind()
      return pcm.short
    }

    fun consumed(frames: Int) {
      head = (head + frames) % CAPACITY
      size -= frames
      submitted += frames
    }

    fun copy(frames: Int) {
      val count = minOf(frames, size, CAPACITY - head)
      if (count == 0) return
      begin()
      pcm.limit((head + count) * BYTES)
      block.put(pcm)
      pcm.clear()
      consumed(count)
    }

    // Only ignore a sustained quiet ending when crossing into another song.
    // A pause inside a song, or a quiet intro, never triggers a transition.
    fun quietTail(): Int {
      var quiet = 0
      val window = RATE / 50
      while (quiet + window <= minOf(size, RATE * 2)) {
        var energy = 0L
        for (frame in 1..window) {
          val offset = (head + size - quiet - frame) % CAPACITY * BYTES
          val left = pcm.getShort(offset).toInt()
          val right = pcm.getShort(offset + 2).toInt()
          energy += left * left + right.toLong() * right
        }
        if (energy > 2L * window * 130 * 130) break // -48 dBFS
        quiet += window
      }
      return if (quiet >= RATE / 3 && quiet < size) quiet else 0
    }

    override fun getPositionUs(): Long {
      if (origin < 0) return 0
      val frames = (played() - origin).coerceIn(0L, submitted)
      if (!advancing && playing && frames > 0) {
        advancing = true
        listeners.forEach { it.onPositionAdvancing(System.currentTimeMillis()) }
      }
      return (frames * 1000000L + RATE - 1) / RATE
    }

    override fun stop() { eos = true }

    override fun flush() {
      if (fade?.from === this || fade?.to === this) {
        val pending = fade
        fade = null
        pending?.finish(false)
      }
      if (active === this) {
        active = null
        updatePlayback()
        output.flush()
        generated = 0
        block.limit(0)
      }
      size = 0
      head = 0
      submitted = 0
      origin = -1
      playing = false
      advancing = false
      eos = false
    }

    override fun release() {
      flush()
      inputs[index] = null
      listeners.forEach { it.onReleased() }
      listeners.clear()
    }
  }
}
