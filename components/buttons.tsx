'use client'
import { useEffect, useRef } from 'react'
import type { Engine } from '@/lib/engine.ts'

export function TransportButtons({ engine, loop, skipping }: { engine: Engine; loop: boolean; skipping: boolean }) {
  return (
    <div className="transport-icons">
      <button type="button" className="icon pad-loop" aria-pressed={loop} aria-label="Loop" title="Loop this clip" onClick={() => engine.toggleLoop()}>
        <svg viewBox="0 0 24 24" aria-hidden><path d="M7.500 7h8a4.500 4.500 0 0 1 4.500 4.500M16.500 17h-8A4.500 4.500 0 0 1 4 12.500" /><path className="solid" d="M8.800 3.400v7.200L4.600 7zM15.200 13.400v7.200l4.200-3.600z" /></svg>
      </button>
      <button type="button" className="icon pad-skip" data-busy={skipping} aria-label="Skip" title="Skip on the next beat" onClick={() => engine.skip()}>
        <svg viewBox="0 0 24 24" aria-hidden><path className="solid" d="M4.500 6.200v11.600l7.600-5.800zM12.100 6.200v11.600l7.600-5.800z" /><path d="M20.300 6.300v11.400" /></svg>
      </button>
    </div>
  )
}

/** A sliding switch built like the faders. The two bars are the two songs' bass, and trade places when the swap happens. */
export function BassSwap({ engine, on }: { engine: Engine; on: boolean }) {
  const bars = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    let frame = 0, last: unknown = null, side = 1
    const draw = () => {
      frame = requestAnimationFrame(draw)
      const deck = engine.fade && !engine.fade.swapped ? engine.outgoing : engine.current
      if (!deck || deck.song === last) return
      last = deck.song
      side = 1 - side
      if (bars.current) bars.current.dataset.side = String(side)
    }
    draw()
    return () => cancelAnimationFrame(frame)
  }, [engine])
  return (
    <button type="button" role="switch" aria-checked={on} className="switch" title="Swaps the two songs' bass halfway through each fade" onClick={() => engine.update({ bassSwap: !on })}>
      <span className="switch-bars" ref={bars} data-side="0" aria-hidden><i /><i /></span>
      <span className="switch-name">Auto bass swap</span>
      <span className="switch-slot" aria-hidden><i /></span>
    </button>
  )
}
