export interface Accents { main: string; second: string; glow: [string, string] }

function toHsl(hex: string): [number, number, number] {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
  const hi = Math.max(r, g, b), lo = Math.min(r, g, b), l = (hi + lo) / 2, d = hi - lo
  if (!d) return [0, 0, l]
  const s = d / (1 - Math.abs(2 * l - 1))
  const h = hi === r ? ((g - b) / d + 6) % 6 : hi === g ? (b - r) / d + 2 : (r - g) / d + 4
  return [h * 60, s, l]
}
const hsl = (h: number, s: number, l: number) => `hsl(${h.toFixed(0)} ${(s * 100).toFixed(0)}% ${(l * 100).toFixed(0)}%)`

/** Turns cover colors into accents bright enough to read on near-black, and dark glows for the background. */
export function accentsFrom(colors: string[]): Accents {
  const [a, b = a] = (colors.length ? colors : ['#8a8380']).map(toHsl)
  const lift = ([h, s, l]: number[]) => hsl(h, Math.min(0.95, s * 1.05), Math.min(0.8, Math.max(0.64, l)))
  const deep = ([h, s, l]: number[]) => hsl(h, Math.min(0.75, s), Math.min(0.3, Math.max(0.14, l * 0.6)))
  // One-color covers still need two tones to tell bass from the rest.
  const close = Math.abs(((a[0] - b[0] + 540) % 360) - 180) < 24
  const second = close ? hsl(a[0], a[1] * 0.5, 0.88) : lift(b)
  return { main: lift(a), second, glow: [deep(a), deep(b)] }
}
