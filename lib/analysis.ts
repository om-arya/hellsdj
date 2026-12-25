import { FFT } from './fft.ts'
import { FADE_BARS } from './timing.ts'

/**
 * Song analysis. Pure and deterministic: the same samples always give the same result.
 * Bump ANALYSIS_VERSION whenever a rule or constant here changes, then run `npm run map:refresh`.
 */
export const ANALYSIS_VERSION = 5

export const CLIP_BARS = [12, 8] as const
export const WAVE_STEP = 0.02

const HOP = 256
const WIN = 1024
const MIN_BPM = 65
const MAX_BPM = 210
/** Runner-up at half or double tempo scoring at least this share of the winner makes the tempo ambiguous. */
export const OCTAVE_MARGIN = 0.92
const THIRDS_MARGIN = 0.15
/** In-between beats hit at least this hard, relative to the main ones, mean the faster tempo is the real one. */
const STEADY_DRUMS = 0.65
/** Mean onset strength on the beats, relative to the song's average onset strength. */
export const MIN_GRID_FIT = 1.9
/** Share of beats that must land on an above-average onset. */
export const MIN_HIT_RATE = 0.65
/** The grid fitted to each half of the preview must agree with the full grid to within this many seconds. */
export const MAX_DRIFT = 0.03
/** How much better a 3-beat pattern must repeat than a 4-beat one before a song counts as not 4/4. */
export const METER_MARGIN = 0.25
const TARGET_LUFS = -14

export type RejectReason = 'silent' | 'poor_grid' | 'tempo_drift' | 'half_or_double_tempo' | 'not_4_4' | 'too_slow_for_8_bars'

export interface BarScore { time: number; loudness: number; bass: number; rise: number; score: number }

export interface Metrics {
  bpm: number
  gridFit: number
  hitRate: number
  drift: number
  octaveBpm: number
  octaveRatio: number
  meter3: number
  meter4: number
}

export interface Analysis {
  reject: RejectReason | null
  metrics: Metrics
  /** Time of the first beat and first bar line inside the preview, in seconds. */
  firstBeat: number
  firstBar: number
  bars: number
  start: number
  gainDb: number
  barScores: BarScore[]
  /** Share of the sound that is low end, and strength of each of the 12 notes, in the bars where the clip fades in and out. */
  bassStart: number | null
  bassEnd: number | null
  notesStart: number[] | null
  notesEnd: number[] | null
  /** Two bytes per WAVE_STEP: peak level, and share of energy that is bass. */
  waveform: Uint8Array
}

interface Features {
  rate: number
  onset: Float64Array
  /** Onsets without the high bands, where off-beat hi-hats live. */
  drumOnset: Float64Array
  lowOnset: Float64Array
  low: Float64Array
  total: Float64Array
}

const mean = (a: ArrayLike<number>, from = 0, to = a.length) => {
  let s = 0
  for (let i = from; i < to; i++) s += a[i]
  return to > from ? s / (to - from) : 0
}

function gaussian(x: Float64Array, sigma: number) {
  const r = Math.ceil(sigma * 3)
  const k = Array.from({ length: 2 * r + 1 }, (_, i) => Math.exp(-((i - r) ** 2) / (2 * sigma * sigma)))
  const sum = k.reduce((a, b) => a + b)
  const out = new Float64Array(x.length)
  for (let i = 0; i < x.length; i++) {
    let s = 0
    for (let j = -r; j <= r; j++) {
      const v = x[i + j]
      if (v !== undefined) s += v * k[j + r]
    }
    out[i] = s / sum
  }
  return out
}

/** Subtract the local average and scale by local level, so quiet passages count as much as loud ones. */
function normalizeOnset(raw: Float64Array, rate: number) {
  const n = raw.length
  const cum = new Float64Array(n + 1)
  for (let i = 0; i < n; i++) cum[i + 1] = cum[i] + raw[i]
  const local = (i: number, half: number) => {
    const a = Math.max(0, i - half), b = Math.min(n, i + half + 1)
    return (cum[b] - cum[a]) / (b - a)
  }
  const near = Math.round(0.25 * rate), wide = Math.round(3 * rate)
  const floor = (cum[n] / n) * 0.1 + 1e-9
  const out = new Float64Array(n)
  for (let i = 0; i < n; i++) out[i] = Math.max(0, raw[i] - local(i, near)) / (local(i, wide) + floor)
  const m = mean(out) || 1
  for (let i = 0; i < n; i++) out[i] /= m
  return out
}

/** Hits: how sharply energy jumps from moment to moment, over the full range and over the bass alone. */
function extractFeatures(y: Float32Array, sr: number): Features {
  const fft = new FFT(WIN)
  const frames = Math.floor((y.length - 2 * PAD) / HOP) + 1
  const hann = Float64Array.from({ length: WIN }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / WIN))
  const BANDS = 24
  const edges = Array.from({ length: BANDS + 1 }, (_, i) => Math.round((30 * (16000 / 30) ** (i / BANDS) * WIN) / sr))
  for (let i = 1; i <= BANDS; i++) edges[i] = Math.max(edges[i], edges[i - 1] + 1)
  const re = new Float64Array(WIN), im = new Float64Array(WIN), power = new Float64Array(WIN / 2)
  const bands = new Float64Array(frames * BANDS)
  const low = new Float64Array(frames), total = new Float64Array(frames)
  const lowBin = Math.ceil((160 * WIN) / sr)
  const store = (f: number) => {
    for (let b = 0; b < BANDS; b++) {
      let e = 0
      for (let k = edges[b]; k < edges[b + 1]; k++) e += power[k]
      bands[f * BANDS + b] = Math.log(1 + 3 * Math.sqrt(e / (edges[b + 1] - edges[b])))
    }
    for (let k = 1; k < WIN / 2; k++) {
      total[f] += power[k]
      if (k <= lowBin) low[f] += power[k]
    }
  }
  // Two real frames per transform: one in the real part, one in the imaginary part.
  for (let f = 0; f < frames; f += 2) {
    const at = PAD + f * HOP - WIN / 2
    for (let i = 0; i < WIN; i++) { re[i] = y[at + i] * hann[i]; im[i] = y[at + HOP + i] * hann[i] }
    fft.transform(re, im)
    for (let k = 1; k < WIN / 2; k++) power[k] = ((re[k] + re[WIN - k]) ** 2 + (im[k] - im[WIN - k]) ** 2) / 4
    store(f)
    if (f + 1 >= frames) break
    for (let k = 1; k < WIN / 2; k++) power[k] = ((im[k] + im[WIN - k]) ** 2 + (re[k] - re[WIN - k]) ** 2) / 4
    store(f + 1)
  }
  // Low, middle and high bands are normalized separately so busy hi-hats can't outvote the drums.
  const raw = [0, 1, 2].map(() => new Float64Array(frames))
  for (let f = 2; f < frames; f++) {
    for (let b = 0; b < BANDS; b++) {
      const d = bands[f * BANDS + b] - bands[(f - 2) * BANDS + b]
      if (d > 0) raw[b < 6 ? 0 : b < 18 ? 1 : 2][f] += d
    }
  }
  const rate = sr / HOP
  const [lo, mid, hi] = raw.map((r) => gaussian(normalizeOnset(r, rate), 1.5))
  const onset = lo.map((v, i) => (v + mid[i] + 0.5 * hi[i]) / 2.5)
  const drumOnset = lo.map((v, i) => (v + mid[i]) / 2)
  return { rate, onset, drumOnset, lowOnset: lo, low, total }
}

/** Average the onset curve over one beat period; returns the strength on the beat and the beat's phase (0 to 1). */
function fold(env: Float64Array, rate: number, bpm: number, from = 0, to = env.length) {
  const period = (60 / bpm) * rate
  const bins = Math.max(24, Math.round(period / 2))
  const sum = new Float64Array(bins), count = new Float64Array(bins)
  const step = bins / period
  let p = ((from / period) % 1) * bins
  for (let i = from; i < to; i++) {
    const a = p | 0, w = p - a, b = a + 1 === bins ? 0 : a + 1
    sum[a] += env[i] * (1 - w); count[a] += 1 - w
    sum[b] += env[i] * w; count[b] += w
    p += step
    if (p >= bins) p -= bins
  }
  let best = 0
  for (let i = 0; i < bins; i++) {
    sum[i] /= count[i] || 1
    if (sum[i] > sum[best]) best = i
  }
  const l = sum[(best + bins - 1) % bins], c = sum[best], r = sum[(best + 1) % bins]
  const d = l - 2 * c + r
  const shift = d < 0 ? (0.5 * (l - r)) / d : 0
  /** Strongest point within an eighth of a beat of a phase. */
  const near = (phase: number) => {
    const c = Math.round(phase * bins), reach = Math.round(bins / 8)
    let at = c, top = -1
    for (let i = c - reach; i <= c + reach; i++) {
      const v = sum[((i % bins) + bins) % bins]
      if (v > top) { top = v; at = i }
    }
    return { on: top, off: Math.abs(at - phase * bins) / bins }
  }
  return { on: c, phase: ((((best + shift) / bins) % 1) + 1) % 1, near }
}

/** How strongly the onset curve repeats after a given number of seconds. */
function repetition(env: Float64Array, rate: number) {
  const n = env.length, m = mean(env), lags = Math.min(n - 1, Math.round(4.2 * rate))
  const x = env.map((v) => v - m)
  let power = 0
  for (const v of x) power += v * v
  const ac = new Float64Array(lags)
  for (let lag = 1; lag < lags; lag++) {
    let s = 0
    for (let i = 0; i < n - lag; i++) s += x[i] * x[i + lag]
    ac[lag] = (s / (n - lag)) / (power / n || 1)
  }
  return (sec: number) => {
    const j = Math.floor(sec * rate)
    return j + 2 < lags ? Math.max(ac[j - 1], ac[j], ac[j + 1], ac[j + 2]) : 0
  }
}

function refine(env: Float64Array, rate: number, around: number, span: number) {
  let best = around, bestOn = -1
  for (let i = -15; i <= 15; i++) {
    const b = around * (1 + (span * i) / 15)
    const on = fold(env, rate, b).on
    if (on > bestOn) { bestOn = on; best = b }
  }
  return best
}

function findTempo(env: Float64Array, drums: Float64Array, rate: number, known?: number) {
  const repeats = repetition(env, rate)
  const tempos: number[] = []
  for (let b = MIN_BPM; b <= MAX_BPM; b *= 1.0015) tempos.push(b)
  const ons = tempos.map((b) => fold(env, rate, b).on)
  const maxOn = Math.max(...ons)
  // Strength on the beat, plus how well the pattern repeats after 1, 2 and 4 beats.
  const fit = (b: number, on: number) => on / maxOn + (repeats(60 / b) + repeats(120 / b) + 1.5 * repeats(240 / b)) / 3.5
  // Gentle lean towards common tempos, which settles most half-or-double questions the way a DJ would.
  const lean = (b: number) => Math.exp(-0.5 * (Math.log2(b / 122) / 0.8) ** 2)
  let bpm = 0, top = -Infinity
  tempos.forEach((b, i) => {
    const s = fit(b, ons[i]) * lean(b)
    if (s > top) { top = s; bpm = b }
  })
  if (known) bpm = refine(env, rate, known, 0.01)
  bpm = refine(env, rate, bpm, 0.002)
  bpm = refine(env, rate, bpm, 0.00025)
  // Hits on thirds of the beat but not on halves mean the beat itself is off by a third.
  let settled = known !== undefined
  if (!settled && repeats(20 / bpm) > repeats(30 / bpm) + THIRDS_MARGIN) {
    const [slow, fast] = [0.75, 1.5].map((x) => refine(env, rate, bpm * x, 0.002))
    const pulse = fold(drums, rate, slow)
    const steady = pulse.near((pulse.phase + 0.5) % 1).on >= STEADY_DRUMS * pulse.on
    const score = (b: number) => fit(b, fold(env, rate, b).on) * lean(b)
    const other = fast <= MAX_BPM && (steady || slow < MIN_BPM || score(fast) > score(slow)) ? fast : slow
    if (other >= MIN_BPM && fold(env, rate, other).on > 0.9 * fold(env, rate, bpm).on) {
      bpm = refine(env, rate, other, 0.00025)
      settled = steady && other === fast
    }
  }
  // A produced track is nearly always at a whole or half BPM; use it when the fit is just as good.
  const round = Math.round(bpm * 2) / 2
  if (Math.abs(round / bpm - 1) < 0.0008 && fold(env, rate, round).on > 0.985 * fold(env, rate, bpm).on) bpm = round
  top = fit(bpm, fold(env, rate, bpm).on) * lean(bpm)
  let octaveBpm = 0, octaveRatio = 0
  for (const b of settled ? [] : [bpm / 2, bpm * 2]) {
    if (b < MIN_BPM || b > MAX_BPM) continue
    const r = (fit(b, fold(env, rate, b).on) * lean(b)) / top
    if (r > octaveRatio) { octaveRatio = r; octaveBpm = b }
  }
  return { bpm, octaveBpm, octaveRatio }
}

/** 12-note energy profile of a time span, used to notice chord changes. */
function makeChroma(y: Float32Array, sr: number) {
  const size = 8192, hop = 4096
  const fft = new FFT(size)
  const re = new Float64Array(size), im = new Float64Array(size)
  const note = new Int8Array(size / 2).fill(-1)
  for (let k = 1; k < size / 2; k++) {
    const hz = (k * sr) / size
    if (hz >= 65 && hz <= 2100) note[k] = ((Math.round(12 * Math.log2(hz / 440)) % 12) + 12) % 12
  }
  const hann = Float64Array.from({ length: size }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / size))
  const count = Math.ceil((y.length - 2 * PAD) / hop)
  const frames = Array.from({ length: count }, () => new Float64Array(12))
  for (let f = 0; f < count; f += 2) {
    const at = PAD + f * hop - size / 2
    for (let i = 0; i < size; i++) { re[i] = y[at + i] * hann[i]; im[i] = (y[at + hop + i] ?? 0) * hann[i] }
    fft.transform(re, im)
    for (let k = 1; k < size / 2; k++) {
      if (note[k] < 0) continue
      const j = size - k
      frames[f][note[k]] += Math.hypot(re[k] + re[j], im[k] - im[j])
      if (f + 1 < count) frames[f + 1][note[k]] += Math.hypot(im[k] + im[j], re[k] - re[j])
    }
  }
  return (from: number, to: number) => {
    const a = Math.max(0, Math.round((from * sr) / hop)), b = Math.min(frames.length, Math.max(a + 1, Math.round((to * sr) / hop)))
    const c = new Float64Array(12)
    for (let f = a; f < b; f++) for (let i = 0; i < 12; i++) c[i] += frames[f][i]
    const m = mean(c)
    let norm = 0
    for (let i = 0; i < 12; i++) { c[i] -= m; norm += c[i] * c[i] }
    norm = Math.sqrt(norm) || 1
    for (let i = 0; i < 12; i++) c[i] /= norm
    return c
  }
}

function correlation(a: number[], lag: number) {
  const n = a.length - lag
  if (n < 8) return 0
  const m = mean(a)
  let num = 0, den = 0
  for (let i = 0; i < a.length; i++) den += (a[i] - m) ** 2
  for (let i = 0; i < n; i++) num += (a[i] - m) * (a[i + lag] - m)
  return den > 0 ? (num / n) / (den / a.length) : 0
}

/** K-weighted loudness (BS.1770 filters, ungated) of a span of mono audio. */
export function loudness(x: Float32Array, sr: number, from: number, to: number) {
  const shelf = biquad('shelf', 1681.97, 0.7072, 3.9998, sr), hp = biquad('hp', 38.135, 0.5003, 0, sr)
  let sum = 0
  const a = Math.max(0, Math.floor(from * sr)), b = Math.min(x.length, Math.floor(to * sr))
  for (let i = a; i < b; i++) { const y = hp(shelf(x[i])); sum += y * y }
  // Mono sum of a stereo pair: add 3 dB so the figure matches the stereo measurement.
  return -0.691 + 10 * Math.log10((2 * sum) / Math.max(1, b - a) + 1e-12)
}

function biquad(kind: 'shelf' | 'hp', f: number, q: number, db: number, sr: number) {
  const w = (2 * Math.PI * f) / sr, c = Math.cos(w), al = Math.sin(w) / (2 * q), A = 10 ** (db / 40), s = 2 * Math.sqrt(A) * al
  const [b0, b1, b2, a0, a1, a2] = kind === 'hp'
    ? [(1 + c) / 2, -(1 + c), (1 + c) / 2, 1 + al, -2 * c, 1 - al]
    : [A * (A + 1 + (A - 1) * c + s), -2 * A * (A - 1 + (A + 1) * c), A * (A + 1 + (A - 1) * c - s),
       A + 1 - (A - 1) * c + s, 2 * (A - 1 - (A + 1) * c), A + 1 - (A - 1) * c - s]
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0
  return (x: number) => {
    const y = (b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2) / a0
    x2 = x1; x1 = x; y2 = y1; y1 = y
    return y
  }
}

function makeWaveform(x: Float32Array, sr: number, feat: Features) {
  const step = Math.round(WAVE_STEP * sr), n = Math.floor(x.length / step)
  const out = new Uint8Array(n * 2)
  for (let i = 0; i < n; i++) {
    let peak = 0
    for (let j = i * step; j < (i + 1) * step; j++) peak = Math.max(peak, Math.abs(x[j]))
    const f = Math.min(feat.total.length - 1, Math.round((i + 0.5) * WAVE_STEP * feat.rate))
    out[2 * i] = Math.min(255, Math.round(peak * 255))
    out[2 * i + 1] = Math.round(255 * (feat.low[f] / (feat.total[f] + 1e-9)))
  }
  return out
}

const scaleToRange = (v: number[]) => {
  const lo = Math.min(...v), hi = Math.max(...v)
  return v.map((x) => (hi - lo > 1e-9 ? (x - lo) / (hi - lo) : 0))
}

/** Rate every bar that leaves enough room to play. Highest score wins; ties go to the earliest bar. */
export function scoreBars(times: number[], clip: number, bar: number, energy: (a: number, b: number) => { loud: number; bass: number }) {
  const spans = times.map((t) => energy(t, t + clip))
  const loudness = scaleToRange(spans.map((s) => s.loud))
  const bass = scaleToRange(spans.map((s) => s.bass))
  // Rise needs at least one beat of audio before the bar to compare against.
  const rise = scaleToRange(times.map((t) => (t < bar / 4 ? 0 : Math.max(0, energy(t, t + bar).loud - energy(Math.max(0, t - bar), t).loud))))
  const rows: BarScore[] = times.map((time, i) => ({
    time, loudness: loudness[i], bass: bass[i], rise: rise[i],
    score: Math.round((0.4 * loudness[i] + 0.3 * bass[i] + 0.3 * rise[i]) * 1e6) / 1e6,
  }))
  let best = 0
  for (let i = 1; i < rows.length; i++) if (rows[i].score > rows[best].score) best = i
  return { rows, best }
}

const PAD = 8192
/** Room on both sides, so analysis windows never read past the ends. */
function padded(x: Float32Array) {
  const y = new Float32Array(x.length + 2 * PAD)
  y.set(x, PAD)
  return y
}

export function analyze(x: Float32Array, sr: number, knownBpm?: number): Analysis {
  const duration = x.length / sr
  const y = padded(x)
  const feat = extractFeatures(y, sr)
  const { rate } = feat
  const empty: Metrics = { bpm: 0, gridFit: 0, hitRate: 0, drift: 0, octaveBpm: 0, octaveRatio: 0, meter3: 0, meter4: 0 }
  const waveform = makeWaveform(x, sr, feat)
  const out: Analysis = { reject: null, metrics: empty, firstBeat: 0, firstBar: 0, bars: 0, start: 0, gainDb: 0, barScores: [], bassStart: null, bassEnd: null, notesStart: null, notesEnd: null, waveform }
  if (loudness(x, sr, 0, duration) < -50) return { ...out, reject: 'silent' }

  // Beat grid.
  const env = feat.onset
  const { bpm, octaveBpm, octaveRatio } = findTempo(env, feat.drumOnset, rate, knownBpm)
  const beat = 60 / bpm
  const full = fold(env, rate, bpm)
  // Off-beat hi-hats can be the loudest thing in a breakdown, so the drums decide which side is the beat.
  const drumFold = fold(feat.drumOnset, rate, bpm)
  const other = (full.phase + 0.5) % 1
  const phase = drumFold.near(other).on > drumFold.near(full.phase).on ? other : full.phase
  // Drift: how far each half of the preview pulls away from the grid, on whichever side it is stronger.
  const half = env.length >> 1
  const pull = (from: number, to: number) => {
    const f = fold(env, rate, bpm, from, to)
    const a = f.near(phase), b = f.near((phase + 0.5) % 1)
    return (Math.max(a.on, b.on) < 0.8 * f.on ? 0.25 : a.on >= b.on ? a.off : b.off) * beat
  }
  const drift = Math.max(pull(0, half), pull(half, env.length))
  const firstBeat = phase * beat
  const beats: number[] = []
  for (let t = firstBeat; t < duration - 0.05; t += beat) beats.push(t)
  const peakNear = (e: Float64Array, t: number) => {
    const c = Math.round(t * rate)
    let m = 0
    for (let i = c - 5; i <= c + 5; i++) m = Math.max(m, e[i] ?? 0)
    return m
  }
  const hits = beats.map((t) => peakNear(env, t))
  const hitRate = hits.filter((h) => h > 1.25).length / hits.length

  // Bar starts: the beat position with the strongest bass hits and chord changes.
  const lowEnv = feat.lowOnset
  const chroma = makeChroma(y, sr)
  const bassHits = beats.map((t) => peakNear(lowEnv, t))
  const chords = beats.map((t) => {
    if (t < beat || t > duration - beat) return 0
    const a = chroma(t - 2 * beat, t), b = chroma(t, t + 2 * beat)
    let dot = 0
    for (let i = 0; i < 12; i++) dot += a[i] * b[i]
    return 1 - dot
  })
  const mb = mean(bassHits) || 1, mc = mean(chords) || 1
  let position = 0, strongest = -1
  for (let p = 0; p < 4; p++) {
    let s = 0, n = 0
    for (let k = p; k < beats.length; k += 4) { s += bassHits[k] / mb + chords[k] / mc; n++ }
    if (s / n > strongest + 1e-9) { strongest = s / n; position = p }
  }

  // Beats per bar: compare how well the beat pattern repeats every 3 beats and every 4.
  const series = [bassHits, hits, chords]
  const repeat = (lag: number) => mean(series.map((s) => correlation(s, lag)))
  const meter3 = (repeat(3) + repeat(6)) / 2, meter4 = (repeat(4) + repeat(8)) / 2
  out.metrics = { bpm, gridFit: full.on, hitRate, drift, octaveBpm, octaveRatio, meter3, meter4 }
  out.firstBeat = firstBeat
  out.firstBar = firstBeat + position * beat

  // Clip: 12 bars, or 8 if the song is too slow, then the best-scoring bar that leaves room for it.
  const bar = 4 * beat
  const end = duration - 0.02
  const barTimes: number[] = []
  for (let t = out.firstBar; t < end; t += bar) barTimes.push(t)
  const bars = CLIP_BARS.find((n) => out.firstBar + n * bar <= end)
  if (bars) {
    const clip = bars * bar
    const candidates = barTimes.filter((t) => t + clip <= end)
    const energy = (a: number, b: number) => {
      const i = Math.max(0, Math.round(a * rate)), j = Math.min(feat.total.length, Math.round(b * rate))
      return { loud: 10 * Math.log10(mean(feat.total, i, j) + 1e-9), bass: 10 * Math.log10(mean(feat.low, i, j) + 1e-9) }
    }
    const { rows, best } = scoreBars(candidates, clip, bar, energy)
    out.bars = bars
    out.start = rows[best].time
    out.barScores = rows
    out.gainDb = Math.max(-12, Math.min(9, TARGET_LUFS - loudness(x, sr, out.start, out.start + clip)))
    const round = (v: number) => Math.round(v * 1000) / 1000
    const edge = (from: number): [number, number[]] => {
      const to = from + FADE_BARS * bar, i = Math.max(0, Math.round(from * rate)), j = Math.min(feat.total.length, Math.round(to * rate))
      return [round(mean(feat.low, i, j) / (mean(feat.total, i, j) + 1e-9)), Array.from(chroma(from, to), round)]
    };
    [out.bassStart, out.notesStart] = edge(out.start);
    [out.bassEnd, out.notesEnd] = edge(out.start + clip - FADE_BARS * bar)
  }

  out.reject =
    full.on < MIN_GRID_FIT || hitRate < MIN_HIT_RATE ? 'poor_grid'
    : drift > MAX_DRIFT ? 'tempo_drift'
    : octaveRatio >= OCTAVE_MARGIN ? 'half_or_double_tempo'
    : meter3 > meter4 + METER_MARGIN && meter3 > 0.15 ? 'not_4_4'
    : !bars ? 'too_slow_for_8_bars'
    : null
  return out
}
