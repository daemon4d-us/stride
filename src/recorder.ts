// Collects microphone audio (s16le, 16 kHz, mono, ~100 ms chunks) and decides when the
// speaker has finished, so a reply can be dictated without a second tap.

const CHUNK_MS = 100
const SILENCE_AFTER_SPEECH_MS = 1500
const GIVE_UP_WITHOUT_SPEECH_MS = 8000
const MAX_MS = 30000
const MIN_SPEECH_LEVEL = 500

export type RecorderEvent = 'continue' | 'finished' | 'no-speech'

export class Recorder {
  private chunks: Uint8Array[] = []
  private elapsed = 0
  private noiseFloor = Infinity
  private heardSpeech = false
  private silence = 0
  /** Recent loudness, 0..1 per chunk, newest last; drives the level meter. */
  levels: number[] = []

  push(chunk: Uint8Array): RecorderEvent {
    this.chunks.push(chunk)
    this.elapsed += CHUNK_MS

    const samples = new Int16Array(chunk.buffer, chunk.byteOffset, Math.floor(chunk.byteLength / 2))
    let sum = 0
    for (const s of samples) sum += s * s
    const level = Math.sqrt(sum / Math.max(1, samples.length))

    // The quietest chunk so far approximates background noise (street, wind).
    this.noiseFloor = Math.min(this.noiseFloor, level)
    const speaking = level > Math.max(MIN_SPEECH_LEVEL, this.noiseFloor * 3)
    this.levels.push(Math.min(1, level / 6000))
    if (this.levels.length > 12) this.levels.shift()

    if (speaking) {
      this.heardSpeech = true
      this.silence = 0
    } else {
      this.silence += CHUNK_MS
    }

    if (this.heardSpeech && this.silence >= SILENCE_AFTER_SPEECH_MS) return 'finished'
    if (!this.heardSpeech && this.elapsed >= GIVE_UP_WITHOUT_SPEECH_MS) return 'no-speech'
    if (this.elapsed >= MAX_MS) return 'finished'
    return 'continue'
  }

  pcm(): Uint8Array {
    const out = new Uint8Array(this.chunks.reduce((n, c) => n + c.length, 0))
    let offset = 0
    for (const c of this.chunks) {
      out.set(c, offset)
      offset += c.length
    }
    return out
  }
}

const BARS = ['▁', '▂', '▃', '▄', '▅', '▆', '▇', '█']

export function meter(levels: number[]) {
  const padded = [...Array(Math.max(0, 12 - levels.length)).fill(0), ...levels]
  return padded.map(l => BARS[Math.min(BARS.length - 1, Math.round(l * (BARS.length - 1)))]).join(' ')
}
