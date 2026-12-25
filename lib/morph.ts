import { glideBeats } from './timing.ts'

export interface MorphJob {
  channels: Float32Array[]
  sampleRate: number
  /** Source frame that plays when the fade starts. */
  start: number
  framesPerBeat: number
  bpm: [number, number]
  /** Playback rate, which sets the pitch, at each end of the fade. */
  rate: [number, number]
  seconds: number
  /** Work from the end, so the last samples (rather than the first) match normal playback exactly. */
  backwards?: boolean
}

/** Renders a fade whose pitch slides while its beats stay on the clock: short overlapping slices, each nudged to line up with the last. */
export function morph(job: MorphJob): Float32Array[] {
  const { sampleRate: sr, start, framesPerBeat, bpm, rate, seconds, backwards } = job
  const total = Math.round(seconds * sr), size = job.channels[0].length
  const x = backwards ? job.channels.map((c) => c.slice().reverse()) : job.channels
  const moment = (n: number) => (backwards ? total - 1 - n : n)
  const position = (n: number) => {
    const at = start + glideBeats(moment(n) / sr, seconds, bpm[0], bpm[1]) * framesPerBeat
    return backwards ? size - 1 - at : at
  }
  const rateAt = (n: number) => rate[0] * (rate[1] / rate[0]) ** (Math.max(0, Math.min(total, moment(n))) / total)

  const hop = Math.round(0.022 * sr), seek = Math.round(0.01 * sr), stride = 8
  const mono = new Float32Array(size)
  for (const c of x) for (let i = 0; i < size; i++) mono[i] += c[i]
  const likeness = (a: number, b: number, step: number) => {
    let dot = 0, power = 1e-9
    for (let i = 0; i < hop; i += step) {
      const u = mono[a + i] ?? 0, v = mono[b + i] ?? 0
      dot += u * v
      power += v * v
    }
    return dot / Math.sqrt(power)
  }

  const out = x.map(() => new Float32Array(total + 2 * hop))
  let natural = position(0)
  for (let n = 0; n < total; n += hop) {
    const r = n ? rateAt(n + hop) : rateAt(0)
    let from = natural
    if (n) {
      const ideal = position(Math.min(total, n + hop)) - r * (Math.min(total, n + hop) - n)
      const score = (at: number, step: number) => {
        const s = likeness(Math.round(natural), Math.round(at), step)
        return s * (1 - 0.15 * Math.sign(s) * Math.abs((at - ideal) / seek))
      }
      let best = -Infinity
      const consider = (at: number, step: number) => {
        const s = score(at, step)
        if (s > best) { best = s; from = at }
      }
      if (Math.abs(natural - ideal) <= seek) consider(natural, stride)
      for (let d = -seek; d <= seek; d += stride) consider(ideal + d, stride)
      if (from !== natural) {
        const around = from
        best = -Infinity
        for (let d = -stride; d <= stride; d++) consider(around + d, 3)
      }
    }
    for (let c = 0; c < x.length; c++) {
      const src = x[c], y = out[c]
      for (let i = 0; i < 2 * hop; i++) {
        const at = from + i * r, k = Math.floor(at), f = at - k
        if (k < 1 || k + 2 >= size) continue
        const p0 = src[k - 1], p1 = src[k], p2 = src[k + 1], p3 = src[k + 2]
        const v = p1 + 0.5 * f * (p2 - p0 + f * (2 * p0 - 5 * p1 + 4 * p2 - p3 + f * (3 * (p1 - p2) + p3 - p0)))
        y[n + i] += v * (!n && i < hop ? 1 : 0.5 - 0.5 * Math.cos((Math.PI * i) / hop))
      }
    }
    natural = from + hop * r
  }
  return out.map((y) => (backwards ? y.slice(0, total).reverse() : y.slice(0, total)))
}
