'use client'
import { useRef, type CSSProperties, type DragEvent, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react'

interface Common {
  label: string
  value: number
  min: number
  max: number
  /** Where double-click returns to. */
  home: number
  step: number
  /** Values closer to home than this snap to it. */
  snapWithin?: number
  text: string
  onChange: (v: number) => void
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))

/** Dragging, arrow keys and double-click reset, shared by knobs and faders. Hold Shift for fine moves. */
function useDrag({ value, min, max, home, step, snapWithin = 0, onChange, label, text }: Common, travel: number, toUnit: (v: number) => number, fromUnit: (u: number) => number) {
  const drag = useRef<{ y: number; unit: number; pointer: number } | null>(null)
  const round = (v: number) => clamp(Math.round(v / step) * step, min, max)
  const nearHome = (v: number) => Math.abs(v - home) < snapWithin - 1e-9
  const snap = (v: number) => (nearHome(round(v)) ? home : round(v))
  // A key press is smaller than the snap zone, so leaving home jumps to its edge.
  const nudge = (by: number) => (value === home && nearHome(round(value + by)) ? home + Math.sign(by) * snapWithin : snap(value + by))
  const move = (e: PointerEvent) => {
    if (!drag.current || e.pointerId !== drag.current.pointer) return
    // The browser can lose the release (a menu opening, the mouse leaving the window), so check the button is still down.
    if (!(e.buttons & 1)) { drag.current = null; return }
    const d = drag.current
    d.unit = clamp(d.unit + ((d.y - e.clientY) / travel) * (e.shiftKey ? 0.2 : 1), 0, 1)
    d.y = e.clientY
    onChange(snap(fromUnit(d.unit)))
  }
  const release = () => { drag.current = null }
  return {
    role: 'slider', tabIndex: 0, 'aria-label': label, 'aria-valuemin': min, 'aria-valuemax': max, 'aria-valuenow': value, 'aria-valuetext': text,
    title: 'Drag to adjust, double-click to reset',
    onPointerDown: (e: PointerEvent) => {
      // Main button only. Ctrl-click opens a menu on a Mac.
      if (e.button !== 0 || e.ctrlKey) return
      e.currentTarget.setPointerCapture(e.pointerId)
      drag.current = { y: e.clientY, unit: toUnit(value), pointer: e.pointerId }
    },
    onPointerMove: move,
    onPointerUp: release,
    onPointerCancel: release,
    onLostPointerCapture: release,
    onDragStart: (e: DragEvent) => e.preventDefault(),
    onDoubleClick: () => onChange(home),
    onKeyDown: (e: KeyboardEvent) => {
      const big = (max - min) / 10
      const by = { ArrowUp: step * 2, ArrowRight: step * 2, ArrowDown: -step * 2, ArrowLeft: -step * 2, PageUp: big, PageDown: -big }[e.key]
      if (by !== undefined) onChange(nudge(by))
      else if (e.key === 'Home') onChange(min)
      else if (e.key === 'End') onChange(max)
      else if (e.key === 'Delete' || e.key === 'Backspace') onChange(home)
      else return
      e.preventDefault()
    },
  }
}

const SWEEP = 270
const polar = (r: number, deg: number) => {
  const a = ((deg - 90) * Math.PI) / 180
  return `${(50 + r * Math.cos(a)).toFixed(2)} ${(50 + r * Math.sin(a)).toFixed(2)}`
}
const arc = (r: number, a: number, b: number) => (Math.abs(b - a) < 0.5 ? '' : `M ${polar(r, Math.min(a, b))} A ${r} ${r} 0 ${Math.abs(b - a) > 180 ? 1 : 0} 1 ${polar(r, Math.max(a, b))}`)

/** `shaded` colors the line by position: darker than the song color below home, near-white above it. */
export function Knob(props: Common & { size?: 'm' | 'l'; ends?: [string, string]; shaded?: boolean }) {
  const { value, min, max, home, label, text, size = 'm', ends, shaded } = props
  const unit = (v: number) => (v - min) / (max - min)
  const drag = useDrag(props, 170, unit, (u) => min + u * (max - min))
  const angle = (v: number) => -SWEEP / 2 + unit(v) * SWEEP
  const on = Math.abs(value - home) > 0.001
  const shade = (v: number) => `color-mix(in oklab, var(--main), var(${v < home ? '--low' : '--high'}) ${((v < home ? (home - v) / (home - min) : (v - home) / (max - home)) * 100).toFixed(1)}%)`
  // SVG has no gradient that follows an arc, so a shaded arc is drawn as short pieces from the middle outwards.
  const pieces = shaded ? Math.ceil(Math.abs(angle(value) - angle(home)) / 5) : 0
  const along = (i: number) => home + ((value - home) * i) / pieces
  return (
    <div className={`knob knob-${size}${shaded ? ' knob-shaded' : ''}`} style={shaded ? { '--tone': shade(value) } as CSSProperties : undefined} data-on={on}>
      <span className="control-label">{label}</span>
      <div className="knob-dial" {...drag}>
        <svg viewBox="0 0 100 100" aria-hidden>
          {Array.from({ length: 11 }, (_, i) => {
            const a = -SWEEP / 2 + (i * SWEEP) / 10
            return <path key={i} className="tick" d={`M ${polar(47, a)} L ${polar(i % 5 ? 44.5 : 42.5, a)}`} />
          })}
          <path className="track" d={arc(38, -SWEEP / 2, SWEEP / 2)} />
          {shaded
            ? <g className="shades">{Array.from({ length: pieces }, (_, i) => <path key={i} className="fill" style={{ stroke: shade(along(i + 1)) }} d={arc(38, angle(along(i)), angle(along(i + 1)))} />)}</g>
            : <path className="fill" d={arc(38, angle(home), angle(value))} />}
        </svg>
        <div className="knob-cap" style={{ transform: `rotate(${angle(value)}deg)` }}><i /></div>
      </div>
      {ends && <div className="knob-ends"><span>{ends[0]}</span><span>{ends[1]}</span></div>}
      <span className="control-value">{text}</span>
    </div>
  )
}

/** `home` sits at `homeAt` of the travel, so an uneven range can still have its zero in the middle. */
export function Fader(props: Common & { homeAt?: number; tint?: 'heat' | 'light'; marks?: string[]; children?: ReactNode }) {
  const { value, min, max, home, homeAt, tint, label, text, marks, children } = props
  const toUnit = (v: number) => homeAt === undefined ? (v - min) / (max - min)
    : v < home ? ((v - min) / (home - min)) * homeAt : homeAt + ((v - home) / (max - home)) * (1 - homeAt)
  const fromUnit = (u: number) => homeAt === undefined ? min + u * (max - min)
    : u < homeAt ? min + (u / homeAt) * (home - min) : home + ((u - homeAt) / (1 - homeAt)) * (max - home)
  const drag = useDrag(props, 118, toUnit, fromUnit)
  const at = toUnit(value) * 100, zero = homeAt === undefined ? 0 : homeAt * 100
  // The number takes the color the line has at the slider's height.
  const away = at >= zero ? (at - zero) / (100 - zero) : (zero - at) / zero
  const tone = tint ? { '--tone': `color-mix(in oklab, var(--main), var(${at >= zero ? '--hot' : '--cold'}) ${(away * 100).toFixed(1)}%)`, '--zero': `${zero}%` } as CSSProperties : undefined
  return (
    <div className={tint ? `fader fader-tint fader-${tint}` : 'fader'} style={tone} data-on={homeAt === undefined || Math.abs(value - home) > 0.001}>
      <span className="control-value">{text}</span>
      <div className="fader-body">
        {marks && <div className="fader-marks" aria-hidden>{marks.map((m) => <span key={m}>{m}</span>)}</div>}
        <div className="fader-rail" {...drag}>
          <div className="fader-slot">
            <div className="fader-fill" style={tint ? { clipPath: `inset(${100 - Math.max(at, zero)}% -10px ${Math.min(at, zero)}%)` } : { bottom: `${Math.min(at, zero)}%`, height: `${Math.abs(at - zero)}%` }} />
          </div>
          <div className="fader-cap" style={{ bottom: `calc(2px + ${at / 100} * (100% - 28px))` }}><i /></div>
        </div>
        {children}
      </div>
      <span className="control-label">{label}</span>
    </div>
  )
}
