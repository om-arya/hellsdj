import { DEFAULTS, Master, type Settings } from './master.ts'
import { BEATS_PER_BAR, FADE_BARS, fadeCurves, glideBeats, glideSeconds, incomingShare } from './timing.ts'
import { accentsFrom, type Accents } from './colors.ts'
import { keyShift } from './key.ts'
import type { MorphJob } from './morph.ts'
import type { MixSong } from './types.ts'

/** Audio kept before the clip's first beat, so loops and fades start just ahead of the hit. */
const LEAD = 0.006
const PAD = 0.03
const LOOKAHEAD = 0.12
const PLAN_AHEAD = 1.5
const JOIN = 0.012
const FADE_BEATS = FADE_BARS * BEATS_PER_BAR
const BASS_CUT = -28

interface Prepared {
  song: MixSong
  buffer: AudioBuffer
  mixBpm: number
  loopStart: number
  loopEnd: number
  beats: number
  accents: Accents
  wave: Uint8Array
}

export interface Deck extends Prepared {
  /** Mix-wide beat number where this song's first beat falls. */
  startBeat: number
  /** Beat number where the current run through the clip ends. */
  endBeat: number
  source: AudioBufferSourceNode
  live: GainNode
  level: GainNode
  shelf: BiquadFilterNode
  fader: GainNode
}

/** An upcoming fade, with both songs' sliding-pitch versions once they are rendered. */
interface Plan { next: Prepared; beat: number; beats: number; slides: AudioBuffer[] | null; done: boolean }
interface Segment { time: number; beat: number; from: number; to: number; length: number }
interface Fade { startBeat: number; beats: number; start: number; end: number; swapped: boolean }

export interface View {
  phase: 'idle' | 'starting' | 'playing' | 'ending'
  song: MixSong | null
  upNext: MixSong | null
  fading: { from: MixSong; to: MixSong } | null
  loop: boolean
  skipping: boolean
  /** Tempo the mix is at, and the one the next song will bring. */
  bpm: number
  targetBpm: number
  nextReady: boolean
  error: string | null
}

const IDLE: View = { phase: 'idle', song: null, upNext: null, fading: null, loop: false, skipping: false, bpm: 0, targetBpm: 0, nextReady: false, error: null }
const decodeWave = (b64: string) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))

export class Engine {
  view: View = IDLE
  settings: Settings = DEFAULTS
  /** Song on screen, the one fading out or in beside it, and the one cued up. */
  current: Deck | null = null
  outgoing: Deck | null = null
  next: Prepared | null = null
  fade: Fade | null = null
  master: Master | null = null

  private ctx: AudioContext | null = null
  private segments: Segment[] = []
  private played: number[] = []
  private avoid: number[] = []
  private cued: Pick<View, 'upNext' | 'nextReady'> = { upNext: null, nextReady: false }
  private listeners = new Set<() => void>()
  private clock: Worker | null = null
  private morpher: Worker | null = null
  private renders = new Map<number, (songs: Float32Array<ArrayBuffer>[][] | null) => void>()
  private renderId = 0
  private plan: Plan | null = null
  private loading = 0
  private run = 0

  subscribe = (fn: () => void) => { this.listeners.add(fn); return () => { this.listeners.delete(fn) } }
  getView = () => this.view
  private set(patch: Partial<View>) {
    this.view = { ...this.view, ...patch }
    this.listeners.forEach((f) => f())
  }

  // ---- controls

  async start(bpm: number) {
    if (this.view.phase !== 'idle') return
    const run = ++this.run
    this.set({ ...IDLE, phase: 'starting', targetBpm: bpm, bpm })
    this.played = []; this.avoid = []; this.segments = []
    const ctx = new AudioContext()
    this.ctx = ctx
    try {
      await ctx.resume()
      await ctx.audioWorklet.addModule('/limiter.js')
      if (run !== this.run) return
      this.master = new Master(ctx, this.settings)
      // Timers slow down in background tabs, but not inside a worker.
      this.clock = new Worker(URL.createObjectURL(new Blob(['setInterval(() => postMessage(0), 25)'], { type: 'text/javascript' })))
      this.clock.onmessage = () => this.tick()
      this.morpher = new Worker(new URL('./morph-worker.ts', import.meta.url), { type: 'module' })
      this.morpher.onmessage = (e) => { this.renders.get(e.data.id)?.(e.data.songs); this.renders.delete(e.data.id) }
      // Without the sliding versions, songs still mix at their own pitch.
      this.morpher.onerror = () => { this.renders.forEach((done) => done(null)); this.renders.clear() }
      this.loadNext()
    } catch (e) {
      this.shutdown()
      this.set({ error: `Audio could not start: ${e instanceof Error ? e.message : e}` })
    }
  }

  skip() {
    if (this.view.phase === 'playing') this.set({ skipping: true, loop: false })
  }

  toggleLoop() {
    if (this.view.phase === 'playing') this.set({ loop: !this.view.loop, skipping: false })
  }

  setTarget(bpm: number) {
    if (bpm === this.view.targetBpm || this.view.phase === 'idle' || this.view.phase === 'ending') return
    this.set({ targetBpm: bpm })
    this.loadNext()
  }

  update(patch: Partial<Settings>) {
    this.settings = { ...this.settings, ...patch }
    this.master?.apply(this.settings)
    this.listeners.forEach((f) => f())
  }

  end() {
    if (this.view.phase === 'idle' || this.view.phase === 'ending') return
    this.set({ phase: 'ending', skipping: false })
    this.master?.fadeAway(1.2)
    const run = this.run
    setTimeout(() => { if (run === this.run) this.shutdown() }, 1300)
  }

  private shutdown() {
    this.run++; this.loading++
    this.clock?.terminate(); this.morpher?.terminate()
    this.renders.clear()
    void this.ctx?.close()
    this.ctx = this.master = this.clock = this.morpher = this.plan = null
    this.current = this.outgoing = this.next = this.fade = null
    this.set(IDLE)
  }

  // ---- loading

  /** Until the title switches mid-fade, "Up next" keeps showing the song that is fading in. */
  private cue(patch: Partial<Pick<View, 'upNext' | 'nextReady'>>) {
    this.cued = { ...this.cued, ...patch }
    if (!this.fade || this.fade.swapped) this.set(this.cued)
  }

  /** Picks, downloads and prepares the next song for the target BPM. A newer call replaces an older one. */
  private async loadNext() {
    const ticket = ++this.loading
    const bpm = this.view.targetBpm
    this.next = null
    this.cue({ upNext: null, nextReady: false })
    let wait = 0
    while (ticket === this.loading) {
      if (wait) await new Promise((r) => setTimeout(r, wait))
      if (ticket !== this.loading) return
      let song: MixSong | null = null
      try {
        const res = await fetch('/api/next', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ bpm, played: this.played, avoid: this.avoid }) })
        const body = await res.json()
        if (!res.ok) throw new Error(body.error ?? `The server answered ${res.status}.`)
        song = body as MixSong
        if (ticket !== this.loading) return
        this.cue({ upNext: song })
        const prepared = await this.prepare(song, bpm)
        if (ticket !== this.loading) return
        this.next = prepared
        this.cue({ nextReady: true })
        this.set({ error: null })
        if (!this.current) this.begin()
        return
      } catch (e) {
        if (ticket !== this.loading) return
        // A song that fails after being picked is set aside so the mix can't get stuck on it.
        if (song) this.avoid.push(song.id)
        this.cue({ upNext: null })
        this.set({ error: e instanceof Error ? e.message : String(e) })
        wait = Math.min(8000, wait ? wait * 2 : 1000)
      }
    }
  }

  private async prepare(song: MixSong, mixBpm: number): Promise<Prepared> {
    const ctx = this.ctx!
    const res = await fetch(song.previewUrl)
    if (!res.ok) throw new Error('A preview could not be downloaded. Trying another song.')
    const full = await ctx.decodeAudioData(await res.arrayBuffer())
    const sr = full.sampleRate
    const clip = (song.bars * BEATS_PER_BAR * 60) / song.bpm

    // Cut out the clip with a little audio on both sides.
    const from = Math.round((song.start - LEAD - PAD) * sr), length = Math.ceil((clip + 2 * PAD) * sr)
    const channels = Array.from({ length: Math.min(2, full.numberOfChannels) }, (_, c) => {
      const x = full.getChannelData(c), y = new Float32Array(length)
      y.set(x.subarray(Math.max(0, from), Math.min(x.length, from + length)), Math.max(0, -from))
      return y
    })

    const loopStart = Math.round(PAD * sr), loopEnd = Math.round(loopStart + clip * sr)
    // Blend the last few milliseconds into the run-up to the first beat, so repeats join without a click.
    const seam = Math.min(loopStart, Math.round(0.006 * sr))
    for (const y of channels) {
      for (let i = 0; i < seam; i++) {
        const w = i / seam
        y[loopEnd - seam + i] = y[loopEnd - seam + i] * (1 - w) + y[loopStart - seam + i] * w
      }
    }
    const buffer = ctx.createBuffer(channels.length, channels[0].length, sr)
    channels.forEach((c, i) => buffer.copyToChannel(c, i))
    return { song, buffer, mixBpm, loopStart: loopStart / sr, loopEnd: loopEnd / sr, beats: song.bars * BEATS_PER_BAR, accents: accentsFrom(song.colors), wave: decodeWave(song.waveform) }
  }

  // ---- beat clock

  get time() {
    if (!this.ctx) return 0
    // What is being heard now, rather than what is being computed.
    return this.ctx.currentTime - (this.ctx.outputLatency || this.ctx.baseLatency || 0)
  }

  beatAt(time: number) {
    let s = this.segments[0]
    if (!s) return 0
    for (const x of this.segments) if (x.time <= time) s = x
    const t = time - s.time
    if (t < s.length) return s.beat + glideBeats(t, s.length, s.from, s.to)
    return s.beat + (s.length ? glideBeats(s.length, s.length, s.from, s.to) : 0) + ((t - s.length) * s.to) / 60
  }

  get incomingShare() {
    return this.fade ? incomingShare((this.time - this.fade.start) / (this.fade.end - this.fade.start)) : 1
  }

  /** The next fade, as far as it is known yet. */
  get upcoming() {
    const { ctx, current, next, plan, view } = this
    if (!ctx || !current || !next || this.fade || view.loop) return null
    if (view.skipping) return plan?.next === next && plan.beats === 1 ? { next, startBeat: plan.beat, beats: 1 } : null
    const startBeat = current.endBeat - FADE_BEATS
    return startBeat > this.beatAt(ctx.currentTime) ? { next, startBeat, beats: FADE_BEATS } : null
  }

  tempoAt(time: number) {
    let s = this.segments[0]
    if (!s) return this.view.bpm
    for (const x of this.segments) if (x.time <= time) s = x
    return s.length ? s.from + (s.to - s.from) * Math.min(1, Math.max(0, (time - s.time) / s.length)) : s.to
  }

  /** Only valid once the last tempo change has finished, which is always true when a fade is scheduled. */
  private timeOf(beat: number) {
    const s = this.segments[this.segments.length - 1]
    const done = s.length ? glideBeats(s.length, s.length, s.from, s.to) : 0
    return s.time + s.length + ((beat - s.beat - done) * 60) / s.to
  }

  // ---- mixing

  private makeDeck(p: Prepared, startBeat: number): Deck {
    const ctx = this.ctx!
    const source = ctx.createBufferSource()
    source.buffer = p.buffer
    // Always looping: a song only leaves when a fade is scheduled, so a slow download never causes silence.
    source.loop = true
    source.loopStart = p.loopStart
    source.loopEnd = p.loopEnd
    const live = ctx.createGain()
    const level = ctx.createGain()
    level.gain.value = 10 ** (p.song.gainDb / 20)
    const shelf = ctx.createBiquadFilter()
    shelf.type = 'lowshelf'
    shelf.frequency.value = 170
    const fader = ctx.createGain()
    source.connect(live).connect(level).connect(shelf).connect(fader).connect(this.master!.input)
    return { ...p, startBeat, endBeat: startBeat + p.beats, source, live, level, shelf, fader }
  }

  /** Clip audio from a given frame, following the loop around its ends. */
  private cut(p: Prepared, from: number, length: number) {
    const sr = p.buffer.sampleRate, end = Math.round(p.loopEnd * sr), loop = end - Math.round(p.loopStart * sr)
    return Array.from({ length: p.buffer.numberOfChannels }, (_, c) => {
      const x = p.buffer.getChannelData(c), y = new Float32Array(length)
      for (let i = 0; i < length; i++) {
        let k = from + i
        while (k >= end) k -= loop
        while (k < 0) k += loop
        y[i] = x[k]
      }
      return y
    })
  }

  private makePlan(beat: number, beats: number) {
    const old = this.current!, next = this.next!, ctx = this.ctx!, sr = next.buffer.sampleRate
    const plan: Plan = { next, beat, beats, slides: null, done: false }
    this.plan = plan
    const from = this.segments[this.segments.length - 1].to, to = next.mixBpm, seconds = glideSeconds(beats, from, to)
    const oldRate = from / old.song.bpm, newRate = to / next.song.bpm
    const shift = 2 ** (keyShift(old.song.notes.end, oldRate, next.song.notes.start, newRate) / 12)
    if (Math.abs(shift - 1) < 0.003) { plan.done = true; return }

    const job = (p: Prepared, into: number, rate: [number, number], backwards: boolean): MorphJob => {
      const framesPerBeat = (60 / p.song.bpm) * sr, margin = Math.round(0.15 * sr)
      const first = Math.round(p.loopStart * sr + into * framesPerBeat)
      return { channels: this.cut(p, first - margin, Math.ceil(beats * framesPerBeat) + 2 * margin), sampleRate: sr, start: margin, framesPerBeat, bpm: [from, to], rate, seconds, backwards }
    }
    const jobs = [job(old, (beat - old.startBeat) % old.beats, [oldRate, oldRate * shift], false), job(next, 0, [newRate / shift, newRate], true)]
    const id = ++this.renderId
    this.renders.set(id, (songs) => {
      plan.done = true
      plan.slides = songs && songs.map((channels) => {
        const buffer = ctx.createBuffer(channels.length, channels[0].length, sr)
        channels.forEach((c, i) => buffer.copyToChannel(c, i))
        return buffer
      })
    })
    this.morpher!.postMessage({ id, jobs }, jobs.flatMap((j) => j.channels.map((c) => c.buffer)))
  }

  private playSlide(deck: Deck, buffer: AudioBuffer, at: number, end: number, incoming: boolean) {
    const ctx = this.ctx!, source = ctx.createBufferSource(), gain = ctx.createGain()
    source.buffer = buffer
    source.connect(gain).connect(deck.level)
    const join = incoming ? end - JOIN : at
    deck.live.gain.setValueAtTime(incoming ? 0 : 1, incoming ? 0 : join)
    if (incoming) deck.live.gain.setValueAtTime(0, join)
    deck.live.gain.linearRampToValueAtTime(incoming ? 1 : 0, join + JOIN)
    gain.gain.setValueAtTime(incoming ? 1 : 0, incoming ? 0 : join)
    if (incoming) gain.gain.setValueAtTime(1, join)
    gain.gain.linearRampToValueAtTime(incoming ? 0 : 1, join + JOIN)
    source.start(at)
  }

  private begin() {
    const p = this.next!, at = this.ctx!.currentTime + 0.08
    this.segments = [{ time: at, beat: 0, from: p.mixBpm, to: p.mixBpm, length: 0 }]
    const deck = this.makeDeck(p, 0)
    // Speed and pitch move together, like a record: faster songs sound higher, slower ones deeper.
    deck.source.playbackRate.value = p.mixBpm / p.song.bpm
    deck.source.start(at, p.loopStart)
    this.master!.setTempo(p.mixBpm, 0, 0)
    this.current = deck
    this.played.push(p.song.id)
    this.set({ phase: 'playing', song: p.song, bpm: p.mixBpm })
    this.loadNext()
  }

  private mixInto({ next: p, beat, beats: fadeBeats, slides }: Plan) {
    this.plan = null
    const old = this.current!, at = this.timeOf(beat)
    const from = this.segments[this.segments.length - 1].to, to = p.mixBpm
    const length = glideSeconds(fadeBeats, from, to)
    this.segments = [...this.segments.slice(-1), { time: at, beat, from, to, length }]

    const deck = this.makeDeck(p, beat)
    const { fadeIn, fadeOut } = fadeCurves()
    for (const d of [old, deck]) {
      d.source.playbackRate.setValueAtTime(from / d.song.bpm, at)
      d.source.playbackRate.linearRampToValueAtTime(to / d.song.bpm, at + length)
    }
    deck.fader.gain.setValueAtTime(0, 0)
    deck.fader.gain.setValueCurveAtTime(fadeIn, at, length)
    old.fader.gain.setValueCurveAtTime(fadeOut, at, length)
    if (this.settings.bassSwap) {
      // The new song's bass waits for the middle of the fade, then trades places with the old one's.
      let swap = at + length / 2
      while (glideBeats(swap - at, length, from, to) < fadeBeats / 2) swap += 0.002
      const quick = Math.min(0.06, length / 8)
      deck.shelf.gain.setValueAtTime(BASS_CUT, 0)
      deck.shelf.gain.setValueAtTime(BASS_CUT, swap)
      deck.shelf.gain.linearRampToValueAtTime(0, swap + quick)
      old.shelf.gain.setValueAtTime(0, swap)
      old.shelf.gain.linearRampToValueAtTime(BASS_CUT, swap + quick)
    }
    deck.source.start(at, p.loopStart)
    if (slides) {
      this.playSlide(old, slides[0], at, at + length, false)
      this.playSlide(deck, slides[1], at, at + length, true)
    }
    old.source.stop(at + length + 0.03)
    this.master!.setTempo(to, at, length)

    old.endBeat = beat + fadeBeats
    this.outgoing = old
    this.current = deck
    this.fade = { startBeat: beat, beats: fadeBeats, start: at, end: at + length, swapped: false }
    this.played.push(p.song.id)
    if (this.played.length > 5000) this.played.shift()
    this.set({ skipping: false, fading: { from: old.song, to: p.song } })
    this.loadNext()
  }

  private tick() {
    const { ctx, current, fade } = this
    if (!ctx || !current || this.view.phase !== 'playing') return
    const now = ctx.currentTime
    if (fade) {
      const heard = this.time
      if (!fade.swapped && this.beatAt(heard) >= fade.startBeat + fade.beats / 2) {
        fade.swapped = true
        this.set({ song: current.song, bpm: current.mixBpm, ...this.cued })
      }
      if (heard < fade.end + 0.02) return
      this.outgoing = this.fade = null
      this.set({ fading: null })
    }
    if (this.view.skipping) {
      if (!this.next) return
      if (this.plan?.next !== this.next || this.plan.beats !== 1 || this.timeOf(this.plan.beat) < now) this.makePlan(Math.ceil(this.beatAt(now + LOOKAHEAD)), 1)
      const plan = this.plan!
      if (plan.done || this.timeOf(plan.beat) - now < 0.04) this.mixInto(plan)
      return
    }
    const fadeBeat = current.endBeat - FADE_BEATS, left = this.timeOf(fadeBeat) - now
    const planned = this.plan?.next === this.next && this.plan?.beat === fadeBeat && this.plan.beats === FADE_BEATS
    if (left < PLAN_AHEAD && left > LOOKAHEAD && this.next && !this.view.loop && !planned) this.makePlan(fadeBeat, FADE_BEATS)
    if (left > LOOKAHEAD) return
    if (this.view.loop || !this.next) {
      // Repeat the clip. If the fade point is already behind us, aim for the next one.
      if (this.timeOf(current.endBeat) - now <= LOOKAHEAD || this.view.loop) current.endBeat += current.beats
      return
    }
    // A song that got ready a little late still enters on a bar line, unless too little of the clip is left.
    const beat = Math.max(current.endBeat - FADE_BEATS, Math.ceil((this.beatAt(now + 0.05) - current.startBeat) / BEATS_PER_BAR) * BEATS_PER_BAR + current.startBeat)
    if (beat > current.endBeat - FADE_BEATS) { current.endBeat += current.beats; return }
    this.mixInto(planned ? this.plan! : { next: this.next, beat, beats: FADE_BEATS, slides: null, done: true })
  }
}
