/** Generated drum tracks with known tempo, bar line and structure. */
export const SR = 44100
interface Opts { bpm: number; offset?: number; beatsPerBar?: number; seconds?: number; hats?: number; quietUntil?: number; fourOnFloor?: boolean; chords?: boolean; drift?: number }

export function drums(o: Opts) {
  const { bpm, offset = 0.3, beatsPerBar = 4, seconds = 29.98, hats = 0.25, quietUntil = 0, fourOnFloor = true, chords = true, drift = 0 } = o
  const x = new Float32Array(Math.floor(seconds * SR))
  let seed = 7
  const noise = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x3fffffff) - 1
  const add = (t: number, len: number, f: (s: number) => number) => {
    const a = Math.round(t * SR)
    for (let i = 0; i < len * SR; i++) if (a + i >= 0 && a + i < x.length) x[a + i] += f(i / SR)
  }
  const roots = [110, 87.31, 130.81, 98]
  let t = offset - beatsPerBar * (60 / bpm)
  for (let k = -beatsPerBar; t < seconds; k++) {
    const beat = 60 / (bpm * (1 + (drift * t) / seconds))
    const inBar = ((k % beatsPerBar) + beatsPerBar) % beatsPerBar
    const g = t < quietUntil - 0.01 ? 0.12 : 1
    const kick = inBar === 0 ? 0.75 : fourOnFloor ? 0.55 : 0
    if (kick) add(t, 0.18, (s) => g * kick * Math.exp(-s * 22) * Math.sin(2 * Math.PI * (50 * s + 4 * (1 - Math.exp(-s * 40)))))
    if (beatsPerBar === 4 ? inBar % 2 === 1 : inBar > 0) add(t, 0.12, (s) => g * 0.3 * Math.exp(-s * 35) * noise())
    if (hats) for (const h of [0, 0.5]) add(t + h * beat, 0.04, (s) => g * hats * Math.exp(-s * 120) * noise())
    if (chords && inBar === 0) {
      const root = roots[(((k / beatsPerBar) % 4) + 4) % 4] * 2
      for (const r of [1, 1.26, 1.498]) add(t, beatsPerBar * beat, (s) => g * 0.05 * Math.sin(2 * Math.PI * root * r * s))
    }
    t += beat
  }
  return x
}

/** Even drum hits on every half beat, slightly softer in between. */
export function rollingDrums(bpm: number, seconds = 29.98) {
  const x = new Float32Array(Math.floor(seconds * SR))
  let seed = 7
  const noise = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x3fffffff) - 1
  for (let k = 0, t = 0.2; t < seconds; k++, t += 30 / bpm) {
    const g = k % 2 ? 0.7 : 1, a = Math.round(t * SR)
    for (let i = 0; i < 0.1 * SR && a + i < x.length; i++) {
      const s = i / SR
      x[a + i] += g * (0.5 * Math.exp(-s * 30) * Math.sin(2 * Math.PI * 60 * s) + 0.25 * Math.exp(-s * 60) * noise())
    }
  }
  return x
}
