'use client'
import { useEffect, useRef } from 'react'
import { WAVE_STEP } from '@/lib/analysis.ts'
import type { Deck, Engine } from '@/lib/engine.ts'

const SPAN = 20

type Span = { startBeat: number; beats: number }
type Strip = { song: Pick<Deck, 'song' | 'beats' | 'wave' | 'accents'>; startBeat: number; out: Span | null }

/** Scrolls the mix past a fixed playhead. Where songs overlap both are drawn, each as loud as it is played there. */
export function Waveform({ engine }: { engine: Engine }) {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const canvas = ref.current!, g = canvas.getContext('2d')!
    let frame = 0, w = 0, h = 0
    const size = new ResizeObserver(() => {
      const r = canvas.getBoundingClientRect(), d = Math.min(2, devicePixelRatio)
      w = r.width; h = r.height
      canvas.width = w * d; canvas.height = h * d
      g.setTransform(d, 0, 0, d, 0, 0)
    })
    size.observe(canvas)

    let strips: Strip[] = []
    const track = (cur: Deck, now: number) => {
      const last = strips.at(-1)
      if (last?.song !== cur) {
        const { fade, outgoing } = engine
        if (last?.song !== outgoing) strips = outgoing ? [{ song: outgoing, startBeat: outgoing.startBeat, out: null }] : []
        if (strips.length) strips[strips.length - 1].out = fade
        strips.push({ song: cur, startBeat: cur.startBeat, out: null })
      }
      strips = strips.filter((s) => !s.out || s.out.startBeat + s.out.beats > now - SPAN / 2)
      const coming = engine.upcoming
      return coming ? [...strips.slice(0, -1), { ...strips[strips.length - 1], out: coming }, { song: coming.next, startBeat: coming.startBeat, out: null }] : strips
    }
    const progress = (fade: Span, beat: number) => Math.min(1, Math.max(0, (beat - fade.startBeat) / fade.beats)) * (Math.PI / 2)
    const drawStrip = ({ song, startBeat, out }: Strip, enter: Span | null, now: number) => {
      // Bars belong to the music rather than the screen, so each keeps its height and color as it scrolls.
      const perBeat = Math.max(1, Math.round(w / SPAN / 5)), space = w / SPAN / perBeat, mid = h / 2
      const first = Math.max(startBeat, Math.floor(now - SPAN / 2)), last = Math.min(now + SPAN / 2, out ? out.startBeat + out.beats : Infinity)
      const steps = 60 / song.song.bpm / WAVE_STEP
      for (let n = 0; first + n / perBeat < last; n++) {
        const beat = first + n / perBeat, x = w / 2 + ((beat - now) / SPAN) * w
        if (x < -space) continue
        const from = song.song.start / WAVE_STEP + ((beat - startBeat) % song.beats) * steps
        let loud = Math.floor(from)
        for (let i = loud + 1; i < from + steps / perBeat; i++) if ((song.wave[i * 2] ?? 0) > (song.wave[loud * 2] ?? 0)) loud = i
        const level = (enter ? Math.sin(progress(enter, beat)) : 1) * (out ? Math.cos(progress(out, beat)) : 1)
        const y = Math.max(1, ((song.wave[loud * 2] ?? 0) / 255) ** 1.4 * (h / 2 - 6) * level)
        const near = 1 - Math.abs(x - w / 2) / (w / 2)
        g.globalAlpha = (x < w / 2 ? 0.3 : 0.9) * Math.max(0, Math.min(1, 0.15 + near * 1.6))
        g.fillStyle = (song.wave[loud * 2 + 1] ?? 0) > 150 ? song.accents.second : song.accents.main
        g.fillRect(x, mid - y, space * 0.6, y * 2)
      }
    }
    // The audio clock moves in small steps, so follow it smoothly.
    let clock = 0, seen = 0
    const smoothTime = () => {
      const t = performance.now() / 1000, dt = t - seen, heard = engine.time
      seen = t
      clock += dt
      clock = Math.abs(heard - clock) > 0.1 ? heard : clock + (heard - clock) * Math.min(1, dt * 3)
      return clock
    }
    const draw = () => {
      frame = requestAnimationFrame(draw)
      g.clearRect(0, 0, w, h)
      const cur = engine.current
      if (!cur) strips = []
      if (!cur || !w) return
      const now = engine.beatAt(smoothTime()), shown = track(cur, now)
      // Beat marks, with bar lines taller.
      for (let b = Math.ceil(now - SPAN / 2); b < now + SPAN / 2; b++) {
        const x = w / 2 + ((b - now) / SPAN) * w, from = shown.findLast((s) => s.startBeat <= b) ?? shown[0], line = (((b - from.startBeat) % 4) + 4) % 4 === 0
        g.globalAlpha = line ? 0.4 : 0.16
        g.fillStyle = '#fff'
        g.fillRect(x - 0.5, 0, 1, line ? 7 : 4)
        g.fillRect(x - 0.5, h - (line ? 7 : 4), 1, line ? 7 : 4)
      }
      shown.forEach((s, i) => drawStrip(s, shown[i - 1]?.out ?? null, now))
      g.globalAlpha = 1
      g.fillStyle = '#fff'
      g.fillRect(w / 2 - 1, 0, 2, h)
    }
    draw()
    return () => { cancelAnimationFrame(frame); size.disconnect() }
  }, [engine])
  return <canvas ref={ref} className="waveform" aria-hidden />
}
