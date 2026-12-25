'use client'
import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties } from 'react'
import { accentsFrom, type Accents } from '@/lib/colors.ts'
import { Engine, type View } from '@/lib/engine.ts'
import { MAX_BPM, MIN_BPM } from '@/lib/picker.ts'
import { TransportButtons } from './buttons'
import { Controller } from './controller'
import { Waveform } from './waveform'

/** Half-typed numbers fall back to the nearest allowed BPM. */
const clampBpm = (v: string) => Math.min(MAX_BPM, Math.max(MIN_BPM, Number(v) || 128))
const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`

const colorVars = (a: Accents) => ({ '--main': a.main, '--second': a.second, '--glow-a': a.glow[0], '--glow-b': a.glow[1] })

export function Mix() {
  const [engine] = useState(() => new Engine())
  const view = useSyncExternalStore(engine.subscribe, engine.getView, engine.getView)
  // Settings live outside the view; subscribing to them keeps the controls live.
  useSyncExternalStore(engine.subscribe, () => engine.settings, () => engine.settings)
  const colors = view.song?.colors
  const [bpm, setBpm] = useState('128')
  const accents = useMemo(() => colors && accentsFrom(colors), [colors])
  const root = useRef<HTMLElement>(null)
  const { fading } = view
  useLayoutEffect(() => {
    if (!fading) return
    const from = Object.entries(colorVars(accentsFrom(fading.from.colors))), to = Object.values(colorVars(accentsFrom(fading.to.colors)))
    let frame = 0
    const draw = () => {
      frame = requestAnimationFrame(draw)
      const share = engine.incomingShare
      root.current?.style.setProperty('--in', share.toFixed(4))
      from.forEach(([name, color], i) => root.current?.style.setProperty(name, `color-mix(in oklab, ${color}, ${to[i]} ${(share * 100).toFixed(2)}%)`))
    }
    draw()
    return () => cancelAnimationFrame(frame)
  }, [engine, fading])
  // During a fade the effect above owns the colors.
  return (
    <main ref={root} style={fading || !accents ? undefined : colorVars(accents) as CSSProperties} data-phase={view.phase} data-fading={!!fading}>
      <div className="glow" aria-hidden />
      {view.song ? <Stage engine={engine} view={view} /> : <StartScreen engine={engine} view={view} bpm={bpm} setBpm={setBpm} />}
    </main>
  )
}

function StartScreen({ engine, view, bpm, setBpm }: { engine: Engine; view: View; bpm: string; setBpm: (v: string) => void }) {
  const n = Number(bpm), valid = bpm !== '' && n >= MIN_BPM && n <= MAX_BPM
  const starting = view.phase === 'starting'
  return (
    <form className="start" onSubmit={(e) => { e.preventDefault(); if (valid) void engine.start(n) }}>
      <h1>hellsdj</h1>
      <input id="bpm" className="start-bpm" aria-label={`BPM, ${MIN_BPM} to ${MAX_BPM}`} inputMode="numeric" autoComplete="off" autoFocus value={bpm} disabled={starting} aria-describedby="range"
        onChange={(e) => setBpm(e.target.value.replace(/\D/g, '').slice(0, 3))} onClick={(e) => e.currentTarget.select()} />
      <input type="range" min={MIN_BPM} max={MAX_BPM} value={valid ? n : 128} disabled={starting} aria-label="BPM" style={{ '--at': `${((clampBpm(bpm) - MIN_BPM) / (MAX_BPM - MIN_BPM)) * 100}%` } as CSSProperties} onChange={(e) => setBpm(e.target.value)} />
      <p id="range" data-bad={!valid}>{valid ? 'BPM' : `Enter a BPM from ${MIN_BPM} to ${MAX_BPM}`}</p>
      {starting ? <p className="finding" role="status">Finding the first song</p> : (
        <button type="submit" className="go" disabled={!valid} aria-label="Start" title="Start">
          <svg viewBox="0 0 20 20" aria-hidden><path d="M5.500 3.300v13.400L16.500 10z" /></svg>
        </button>
      )}
      {view.error && <p className="error" role="alert">{view.error}</p>}
    </form>
  )
}

function Stage({ engine, view }: { engine: Engine; view: View }) {
  const song = view.song!
  const cover = useRef<HTMLDivElement>(null), dot = useRef<HTMLDivElement>(null), at = useRef<HTMLSpanElement>(null), total = useRef<HTMLSpanElement>(null)
  const dialog = useRef<HTMLDialogElement>(null)

  useEffect(() => {
    let frame = 0
    const still = matchMedia('(prefers-reduced-motion: reduce)')
    const draw = () => {
      frame = requestAnimationFrame(draw)
      // Until the halfway point of a fade, the outgoing song is still the one on screen.
      const deck = engine.fade && !engine.fade.swapped ? engine.outgoing : engine.current
      if (!deck) return
      const beat = engine.beatAt(engine.time), into = beat - Math.floor(beat), first = Math.floor(beat - deck.startBeat) % 4 === 0
      const kick = still.matches ? 0 : Math.exp(-into * 5) * (first ? 1 : 0.6)
      cover.current?.style.setProperty('--kick', kick.toFixed(3))
      const rel = Math.max(0, beat - deck.startBeat), done = beat >= deck.endBeat ? 1 : (rel % deck.beats) / deck.beats
      const length = (deck.beats * 60) / deck.mixBpm
      dot.current?.style.setProperty('--at', String(done))
      if (at.current) at.current.textContent = clock(done * length)
      if (total.current) total.current.textContent = clock(length)
    }
    draw()
    return () => cancelAnimationFrame(frame)
  }, [engine])

  const next = view.upNext
  return (
    <div className="mix">
      <header>
        <a className="wordmark" href="https://github.com/om-arya/hellsdj" target="_blank" rel="noreferrer" title="Open on GitHub" aria-label="hellsdj on GitHub (opens in a new tab)">hellsdj</a>
        <button type="button" className="quiet" onClick={() => dialog.current?.showModal()}>End mix</button>
      </header>

      <div className="stage">
        <div className="cover-area">
          <div className="cover" ref={cover}>
            {(view.fading ? [view.fading.from, view.fading.to] : [song]).map((s) => (
              // eslint-disable-next-line @next/next/no-img-element
              <img key={s.id} draggable={false} src={s.cover} alt={s.id === song.id ? `Cover of ${s.album}` : ''} data-arriving={s.id === view.fading?.to.id} />
            ))}
          </div>
        </div>
        <aside className="up-next" aria-label="Up next" data-ready={view.nextReady}>
          <h2>Up next</h2>
          {next ? (
            <div key={next.id} className="up-next-song">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img draggable={false} src={next.cover} alt="" />
              <p><b>{next.title}</b><span>{next.artist}</span></p>
            </div>
          ) : <div className="up-next-song"><div className="blank" /><p><span>{view.error ? 'Trying again' : 'Choosing'}</span></p></div>}
        </aside>
      </div>

      <div className="title" key={song.id} aria-live="polite">
        <h1><a href={`https://www.deezer.com/track/${song.id}`} target="_blank" rel="noreferrer" title="Open on Deezer">{song.title}</a></h1>
        <p>{song.artist}</p>
      </div>

      <Waveform engine={engine} />

      <div className="transport">
        <span className="time" ref={at}>0:00</span>
        <div className="line" ref={dot} aria-hidden><i /></div>
        <span className="time" ref={total}>0:00</span>
        <TransportButtons engine={engine} loop={view.loop} skipping={view.skipping} />
      </div>
      <p className="notice" role="status">{view.error ? `${view.error} This song repeats until the next one is ready.` : view.skipping && !view.nextReady ? 'Skipping as soon as the next song is ready' : ''}</p>

      <Controller engine={engine} view={view} />

      <dialog ref={dialog} onClick={(e) => { if (e.target === e.currentTarget) e.currentTarget.close() }}>
        <h2>End this mix?</h2>
        <p>The music fades out and you go back to picking a BPM.</p>
        <div>
          <button type="button" className="pad" onClick={() => dialog.current?.close()}>Keep playing</button>
          <button type="button" className="pad pad-end" onClick={() => { dialog.current?.close(); engine.end() }}>End mix</button>
        </div>
      </dialog>
    </div>
  )
}
