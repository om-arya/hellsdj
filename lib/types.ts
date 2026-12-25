/** What the browser receives for each song. */
export interface MixSong {
  id: number
  title: string
  artist: string
  album: string
  bpm: number
  bars: number
  start: number
  gainDb: number
  cover: string
  colors: string[]
  /** Base64, 2 bytes per 20 ms: peak level, bass share. */
  waveform: string
  previewUrl: string
  /** Strength of each of the 12 notes in the clip's first and last 2 bars. */
  notes: { start: number[]; end: number[] }
}
