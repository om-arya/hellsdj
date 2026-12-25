import { fadeCurves } from './timing.ts'

export const EQ_BANDS = [60, 150, 400, 1000, 2400, 15000]
const EQ_WIDTHS = [0.8, 1.05, 1.05, 1.05, 0.65, 0]
export const EQ_MAX = 24
export const EQ_MIN = -24

export interface Settings {
  volume: number
  eq: number[]
  echo: number
  reverb: number
  compression: number
  /** -1 removes highs, 0 is off, 1 removes lows. */
  filter: number
  bassSwap: boolean
}

export const FILTER_OFF = 0.03
export const DEFAULTS: Settings = { volume: 0.8, eq: EQ_BANDS.map(() => 0), echo: 0, reverb: 0, compression: 0, filter: 0, bassSwap: true }

/** Everything the DJ controls touch. Decks feed `input`; settings hold across songs. */
export class Master {
  readonly input: GainNode
  readonly analyser: AnalyserNode
  private ctx: AudioContext
  private eq: BiquadFilterNode[]
  private lp: BiquadFilterNode
  private hp: BiquadFilterNode
  private comp: DynamicsCompressorNode
  private echoSend: GainNode
  private echoFeedback: GainNode
  private delay: DelayNode
  private reverbSend: GainNode
  private volume: GainNode
  private out: GainNode

  constructor(ctx: AudioContext, settings: Settings) {
    this.ctx = ctx
    this.input = ctx.createGain()
    this.eq = EQ_BANDS.map((hz, i) => {
      const f = ctx.createBiquadFilter()
      f.type = i === EQ_BANDS.length - 1 ? 'highshelf' : 'peaking'
      f.frequency.value = i === EQ_BANDS.length - 1 ? 7500 : hz
      f.Q.value = EQ_WIDTHS[i]
      return f
    })
    this.lp = ctx.createBiquadFilter(); this.lp.type = 'lowpass'; this.lp.frequency.value = 20000
    this.hp = ctx.createBiquadFilter(); this.hp.type = 'highpass'; this.hp.frequency.value = 10
    this.comp = ctx.createDynamicsCompressor()
    this.comp.attack.value = 0.004; this.comp.release.value = 0.14; this.comp.knee.value = 8
    const sum = ctx.createGain()

    this.echoSend = ctx.createGain()
    this.delay = ctx.createDelay(3)
    this.echoFeedback = ctx.createGain()
    const damp = ctx.createBiquadFilter(); damp.type = 'lowpass'; damp.frequency.value = 4200
    const thin = ctx.createBiquadFilter(); thin.type = 'highpass'; thin.frequency.value = 180
    this.echoSend.connect(this.delay).connect(damp).connect(thin).connect(sum)
    thin.connect(this.echoFeedback).connect(this.delay)

    this.reverbSend = ctx.createGain()
    const space = ctx.createConvolver()
    space.buffer = impulse(ctx)
    const clear = ctx.createBiquadFilter(); clear.type = 'highpass'; clear.frequency.value = 200
    this.reverbSend.connect(clear).connect(space).connect(sum)

    const limiter = new AudioWorkletNode(ctx, 'limiter', { outputChannelCount: [2] })
    this.volume = ctx.createGain()
    this.out = ctx.createGain()
    this.analyser = ctx.createAnalyser()
    this.analyser.fftSize = 1024

    let node: AudioNode = this.input
    for (const n of [...this.eq, this.lp, this.hp, this.comp]) node = node.connect(n)
    node.connect(sum)
    node.connect(this.echoSend)
    node.connect(this.reverbSend)
    sum.connect(limiter).connect(this.volume).connect(this.out).connect(this.analyser)
    this.out.connect(ctx.destination)
    this.apply(settings, true)
  }

  apply(s: Settings, instant = false) {
    const set = (p: AudioParam, v: number) => (instant ? p.setValueAtTime(v, this.ctx.currentTime) : p.setTargetAtTime(v, this.ctx.currentTime, 0.02))
    s.eq.forEach((db, i) => set(this.eq[i].gain, db))
    const f = Math.abs(s.filter) < FILTER_OFF ? 0 : s.filter
    set(this.lp.frequency, f < 0 ? 20000 * (140 / 20000) ** -f : 20000)
    set(this.hp.frequency, f > 0 ? 20 * (7000 / 20) ** f : 10)
    set(this.lp.Q, f < 0 ? Math.min(6, -f * 18) : 0)
    set(this.hp.Q, f > 0 ? Math.min(6, f * 18) : 0)
    set(this.comp.threshold, -46 * s.compression)
    set(this.comp.ratio, 1 + 11 * s.compression)
    set(this.echoSend.gain, s.echo * 0.75)
    set(this.echoFeedback.gain, s.echo > 0 ? 0.25 + s.echo * 0.5 : 0)
    set(this.reverbSend.gain, s.reverb * 1.1)
    // Squared so the fader feels even across its travel.
    set(this.volume.gain, s.volume * s.volume)
  }

  /** Echo repeats every three quarters of a beat, following the tempo. */
  setTempo(bpm: number, at: number, glide: number) {
    const t = 45 / bpm
    this.delay.delayTime.cancelScheduledValues(at)
    if (glide > 0) {
      this.delay.delayTime.setValueAtTime(this.delay.delayTime.value, at)
      this.delay.delayTime.linearRampToValueAtTime(t, at + glide)
    } else this.delay.delayTime.setValueAtTime(t, at)
  }

  fadeAway(seconds: number) {
    this.out.gain.setValueCurveAtTime(fadeCurves().fadeOut, this.ctx.currentTime, seconds)
  }
}

/** Reverb tail: stereo noise that dies away over about two and a half seconds. */
function impulse(ctx: AudioContext) {
  const len = Math.floor(ctx.sampleRate * 2.6), buf = ctx.createBuffer(2, len, ctx.sampleRate)
  for (let c = 0; c < 2; c++) {
    const d = buf.getChannelData(c)
    let low = 0
    for (let i = 0; i < len; i++) {
      const t = i / len
      low += ((Math.random() * 2 - 1) - low) * (0.75 - 0.55 * t)
      d[i] = low * (1 - t) ** 3.2 * Math.min(1, i / (0.012 * ctx.sampleRate))
    }
  }
  return buf
}
