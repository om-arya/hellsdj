import type { Candidate } from './db.ts'

export const MIN_BPM = 90
export const MAX_BPM = 200
/** The same artist never plays again within this many songs, or fewer when there aren't enough artists. */
export const ARTIST_GAP = 10
/** Songs this close to the chosen BPM are always in range. */
export const NATURAL_RANGE = 0.04
const WANTED_ARTISTS = 30
const WANTED_SONGS = 100
const EXTRA_REACH = 0.08
const NEAREST = 10
const SHORTLIST = 10

/** How far a song's speed has to change, treating faster and slower alike. */
export const distance = (songBpm: number, bpm: number) => Math.abs(Math.log(songBpm / bpm))

export interface Pick { id: number; bpm: number; repeat: boolean; range: number }

export function pickSong(songs: Candidate[], bpm: number, played: number[], random: () => number = Math.random): Pick | null {
  const byId = new Map(songs.map((s) => [s.id, s]))
  if (!songs.length) return null
  const allowed = (gap: number) => {
    const recent = new Set(played.slice(Math.max(0, played.length - gap)).flatMap((id) => byId.get(id)?.artists ?? []))
    return songs.filter((s) => !s.artists.some((a) => recent.has(a)))
  }
  let gap = Math.min(ARTIST_GAP, new Set(songs.flatMap((s) => s.artists)).size - 1), open = allowed(gap)
  // Artists who only appear on each other's songs can still block everything.
  while (!open.length) open = allowed(--gap)
  const free = open.map((s) => ({ ...s, away: distance(s.bpm, bpm) })).sort((a, b) => a.away - b.away || a.id - b.id)

  const nearest = new Map<number, number>()
  for (const s of songs) for (const a of s.artists) nearest.set(a, Math.min(nearest.get(a) ?? Infinity, distance(s.bpm, bpm)))
  const artistReach = [...nearest.values()].sort((a, b) => a - b)
  const songReach = songs.map((s) => distance(s.bpm, bpm)).sort((a, b) => a - b)
  const artists = Math.min(artistReach.length, Math.max(ARTIST_GAP + 1, Math.min(WANTED_ARTISTS, Math.floor(artistReach.length / 3))))
  const count = Math.max(1, Math.min(WANTED_SONGS, Math.floor(songs.length / 4)))
  const range = Math.max(Math.log(1 + NATURAL_RANGE), artistReach[artists - 1], songReach[count - 1], free[0].away) + 1e-9

  const lastPlayed = new Map(played.map((id, i) => [id, i]))
  const last = byId.get(played[played.length - 1])
  const smoothest = <T extends Candidate>(pool: T[]) => {
    const left = [...pool], list: T[] = []
    while (left.length && list.length < SHORTLIST) list.push(...left.splice(Math.floor(random() * left.length), 1))
    if (!last) return list[0]
    const cost = (s: T) => Math.abs(s.bassStart - last.bassEnd)
    return list.reduce((a, b) => (cost(b) < cost(a) ? b : a))
  }
  const unplayed = free.filter((s) => !lastPlayed.has(s.id) && s.away <= range + EXTRA_REACH)
  const inRange = unplayed.filter((s) => s.away <= range)
  if (unplayed.length) {
    const s = smoothest(inRange.length ? inRange : unplayed.slice(0, NEAREST))
    return { id: s.id, bpm: s.bpm, repeat: false, range }
  }
  const oldest = free.filter((s) => s.away <= range + EXTRA_REACH).sort((a, b) => lastPlayed.get(a.id)! - lastPlayed.get(b.id)!)
  const s = smoothest(oldest.slice(0, Math.ceil(oldest.length / 2)))
  return { id: s.id, bpm: s.bpm, repeat: true, range }
}
