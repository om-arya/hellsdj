/** Pure mix arithmetic, shared by the engine and the tests. */
export const BEATS_PER_BAR = 4
/** Stored measurements cover the fade, so raise ANALYSIS_VERSION and refresh after changing this. */
export const FADE_BARS = 4

/** Seconds needed to play some beats while the tempo moves in a straight line from one BPM to another. */
export const glideSeconds = (beats: number, from: number, to: number) => (beats * 120) / (from + to)

/** Beats played `t` seconds into a glide that lasts `length` seconds. */
export const glideBeats = (t: number, length: number, from: number, to: number) => (from * t + ((to - from) * t * t) / (2 * length)) / 60

/** How much of the sound's power is the incoming song, `t` (0 to 1) into a fade. */
export const incomingShare = (t: number) => Math.sin(Math.min(1, Math.max(0, t)) * (Math.PI / 2)) ** 2

/** Equal-power curves: the two gains' squares always add up to 1, so volume stays steady. */
export function fadeCurves(points = 65) {
  const fadeIn = new Float32Array(points), fadeOut = new Float32Array(points)
  for (let i = 0; i < points; i++) {
    const a = (i / (points - 1)) * (Math.PI / 2)
    fadeIn[i] = Math.sin(a)
    fadeOut[i] = Math.cos(a)
  }
  fadeOut[points - 1] = 0
  return { fadeIn, fadeOut }
}
