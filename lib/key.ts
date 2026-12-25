function transpose(notes: number[], semitones: number) {
  const shift = ((semitones % 12) + 12) % 12, whole = Math.floor(shift), part = shift - whole
  const out = notes.map((_, i) => notes[(i - whole + 12) % 12] * (1 - part) + notes[(i - whole + 11) % 12] * part)
  const size = Math.hypot(...out) || 1
  return out.map((v) => v / size)
}

/**
 * Semitones, from -6 to 6, that the ending song slides to land in the next song's key.
 * Close keys win near-ties, so songs that already fit barely move.
 */
export function keyShift(end: number[], endSpeed: number, start: number[], startSpeed: number) {
  let best = -Infinity, shift = 0
  for (let k = 0; k < 12; k++) {
    const raw = k + 12 * Math.log2(startSpeed / endSpeed), near = raw - 12 * Math.round(raw / 12)
    const score = transpose(end, k).reduce((s, v, i) => s + v * start[i], 0) - 0.03 * Math.abs(near)
    if (score > best) { best = score; shift = near }
  }
  return shift
}
