'use client'
import { useEffect, useRef, useState } from 'react'
import type { Engine, View } from '@/lib/engine.ts'
import { DEFAULTS, EQ_BANDS, EQ_MAX, EQ_MIN, FILTER_OFF } from '@/lib/master.ts'
import { MAX_BPM, MIN_BPM } from '@/lib/picker.ts'
import { BassSwap } from './buttons'
import { Fader, Knob } from './controls'

const EQ_LABELS = EQ_BANDS.map((hz) => (hz < 1000 ? `${hz}` : `${hz / 1000}k`))
const percent = (v: number) => (v < 0.005 ? 'Off' : `${Math.round(v * 100)}%`)

export function Controller({ engine, view }: { engine: Engine; view: View }) {
  const s = engine.settings
  return (
    <section className="controller" aria-label="DJ controls">
      <Tempo engine={engine} view={view} />
      <Equalizer engine={engine} />
      <div className="module module-filter">
        <h2>Sweep</h2>
        <Knob label="Filter" size="l" value={s.filter} min={-1} max={1} home={0} step={0.01} snapWithin={FILTER_OFF} ends={['Low', 'High']} shaded
          text={Math.abs(s.filter) < FILTER_OFF ? 'Off' : `${s.filter < 0 ? 'Low' : 'High'} pass ${Math.round(Math.abs(s.filter) * 100)}`} onChange={(filter) => engine.update({ filter })} />
      </div>
      <div className="module module-fx" role="group" aria-label="Effects">
        <h2>Effects</h2>
        <div className="row">
          <Knob label="Echo" value={s.echo} min={0} max={1} home={0} step={0.01} shaded text={percent(s.echo)} onChange={(echo) => engine.update({ echo })} />
          <Knob label="Reverb" value={s.reverb} min={0} max={1} home={0} step={0.01} shaded text={percent(s.reverb)} onChange={(reverb) => engine.update({ reverb })} />
          <Knob label="Compress" value={s.compression} min={0} max={1} home={0} step={0.01} shaded text={percent(s.compression)} onChange={(compression) => engine.update({ compression })} />
        </div>
        <BassSwap engine={engine} on={s.bassSwap} />
      </div>
      <div className="module module-out">
        <h2>Output</h2>
        <Fader label="Volume" value={s.volume} min={0} max={1} home={DEFAULTS.volume} step={0.01} tint="light" text={`${Math.round(s.volume * 100)}`} onChange={(volume) => engine.update({ volume })}>
          <Meter engine={engine} />
        </Fader>
      </div>
    </section>
  )
}

const RESET_MS = 500

function Equalizer({ engine }: { engine: Engine }) {
  const { eq } = engine.settings
  const frame = useRef(0)
  /** Bands still gliding back to 0. Touching a slider takes it out, so it stays under your hand. */
  const gliding = useRef(new Set<number>())
  useEffect(() => () => cancelAnimationFrame(frame.current), [])

  const set = (band: number, v: number) => {
    gliding.current.delete(band)
    engine.update({ eq: engine.settings.eq.map((x, i) => (i === band ? v : x)) })
  }
  const reset = () => {
    cancelAnimationFrame(frame.current)
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return engine.update({ eq: [...DEFAULTS.eq] })
    const from = [...engine.settings.eq], began = performance.now()
    gliding.current = new Set(from.keys())
    const step = (now: number) => {
      const t = Math.min(1, Math.max(0, (now - began) / RESET_MS))
      const left = t < 0.5 ? 1 - 4 * t ** 3 : (2 - 2 * t) ** 3 / 2
      engine.update({ eq: engine.settings.eq.map((x, i) => (gliding.current.has(i) ? DEFAULTS.eq[i] + (from[i] - DEFAULTS.eq[i]) * left : x)) })
      if (t < 1 && gliding.current.size) frame.current = requestAnimationFrame(step)
    }
    frame.current = requestAnimationFrame(step)
  }

  return (
    <div className="module module-eq" role="group" aria-label="Equalizer">
      <h2>EQ</h2>
      <button type="button" className="reset" aria-label="Reset EQ" title="Reset EQ" onClick={reset}>
        <svg viewBox="0 0 20 20" aria-hidden><path d="M4.500 3.500v4h4M4.800 7.500a6.200 6.200 0 1 1-.9 4.500" /></svg>
      </button>
      <div className="row">
        {EQ_LABELS.map((hz, i) => {
          const db = Math.round(eq[i] * 2) / 2
          return (
            <div key={hz} style={{ display: 'contents' }} onPointerDownCapture={() => gliding.current.delete(i)}>
              <Fader label={hz} value={eq[i]} min={EQ_MIN} max={EQ_MAX} home={0} homeAt={0.5} tint="heat" step={0.5}
                text={`${db > 0 ? '+' : ''}${db.toFixed(db % 1 ? 1 : 0)}`} marks={i === 0 ? [`+${EQ_MAX}`, '0', `${EQ_MIN}`] : undefined} onChange={(v) => set(i, v)} />
            </div>
          )
        })}
      </div>
    </div>
  )
}

function Tempo({ engine, view }: { engine: Engine; view: View }) {
  const [draft, setDraft] = useState<string | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const pending = useRef(view.targetBpm)
  const fresh = useRef(false)
  const [shown, setShown] = useState(view.targetBpm)
  useEffect(() => { pending.current = view.targetBpm; setShown(view.targetBpm) }, [view.targetBpm])
  useEffect(() => () => clearTimeout(timer.current), [])
  // Wait for the clicks to stop, so each step doesn't fetch another song.
  const nudge = (by: number) => {
    pending.current = Math.min(MAX_BPM, Math.max(MIN_BPM, pending.current + by))
    setShown(pending.current)
    clearTimeout(timer.current)
    timer.current = setTimeout(() => engine.setTarget(pending.current), 450)
  }
  const commit = () => {
    const n = Math.round(Number(draft))
    if (draft !== null && draft.trim() && Number.isFinite(n)) {
      const v = Math.min(MAX_BPM, Math.max(MIN_BPM, n))
      setShown(v)
      engine.setTarget(v)
    }
    setDraft(null)
  }
  const moving = shown !== Math.round(view.bpm)
  return (
    <div className="module module-tempo" data-moving={moving}>
      <h2>Tempo</h2>
      <input inputMode="numeric" aria-label={`Target BPM, ${MIN_BPM} to ${MAX_BPM}`} value={draft ?? shown} onFocus={(e) => { setDraft(String(shown)); fresh.current = true; e.target.select() }}
        // Releasing the mouse drops the selection made on focus, so the first click selects again. Later clicks place the cursor.
        onClick={(e) => { if (fresh.current) e.currentTarget.select(); fresh.current = false }}
        onChange={(e) => setDraft(e.target.value.replace(/\D/g, '').slice(0, 3))} onBlur={commit}
        onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); if (e.key === 'ArrowUp') { e.preventDefault(); setDraft(null); nudge(1) } if (e.key === 'ArrowDown') { e.preventDefault(); setDraft(null); nudge(-1) } }} />
      <div className="tempo-buttons">
        <button type="button" className="pad" onClick={() => nudge(-1)} aria-label="Lower target BPM">−</button>
        <button type="button" className="pad" onClick={() => nudge(1)} aria-label="Raise target BPM">+</button>
      </div>
      <p>{moving ? `${Math.round(view.bpm)} now, ${shown} from the next song` : 'BPM'}</p>
    </div>
  )
}

function Meter({ engine }: { engine: Engine }) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    let frame = 0, level = 0
    const data = new Float32Array(1024)
    const draw = () => {
      let peak = 0
      if (engine.master) {
        engine.master.analyser.getFloatTimeDomainData(data)
        for (const v of data) peak = Math.max(peak, Math.abs(v))
      }
      level = Math.max(peak, level * 0.93)
      const db = 20 * Math.log10(level + 1e-6)
      ref.current?.style.setProperty('--level', String(Math.max(0, Math.min(1, 1 + db / 42))))
      frame = requestAnimationFrame(draw)
    }
    draw()
    return () => cancelAnimationFrame(frame)
  }, [engine])
  return <div className="meter" ref={ref} aria-hidden><i /></div>
}
