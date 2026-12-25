import { existsSync } from 'node:fs'
import { DB_PATH, getSong, openDb, songsInRange, type Candidate, type Db } from '@/lib/db.ts'
import { deezer, DeezerError, previewKey, type DeezerTrack } from '@/lib/deezer.ts'
import { MAX_BPM, MIN_BPM, pickSong } from '@/lib/picker.ts'
import type { MixSong } from '@/lib/types.ts'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const TRIES = 8
let db: Db | null = null

const fail = (status: number, error: string) => Response.json({ error }, { status })
const isIdList = (v: unknown): v is number[] => Array.isArray(v) && v.length <= 5000 && v.every((n) => Number.isSafeInteger(n))

export async function POST(request: Request) {
  const body = await request.json().catch(() => null)
  const bpm = Number(body?.bpm)
  if (!(bpm >= MIN_BPM && bpm <= MAX_BPM)) return fail(400, `BPM must be between ${MIN_BPM} and ${MAX_BPM}.`)
  if (!isIdList(body.played) || !isIdList(body.avoid)) return fail(400, 'played and avoid must be lists of song IDs.')
  if (!existsSync(DB_PATH)) return fail(503, 'The song database is missing. Add artists with "npm run map:add" to build it.')
  db ??= openDb(DB_PATH, true)

  const avoid = new Set<number>(body.avoid)
  // Widening has no limit, so every playable song is a candidate; the picker decides how far to reach.
  const all: Candidate[] = songsInRange(db, 0, 1000)
  if (!all.length) return fail(503, 'There are no songs yet. Add artists with "npm run map:add".')
  for (let i = 0; i < TRIES; i++) {
    const pick = pickSong(all.filter((s) => !avoid.has(s.id)), bpm, body.played)
    if (!pick) return fail(409, 'None of the songs could be played. Add more artists with "npm run map:add".')
    avoid.add(pick.id)
    const row = getSong(db, pick.id)!
    let track: DeezerTrack
    try {
      track = await deezer<DeezerTrack>(`/track/${pick.id}`, 3)
    } catch (e) {
      if (e instanceof DeezerError && e.code === 800) continue // no longer on Deezer
      return fail(502, 'Deezer is not answering right now.')
    }
    // Start points belong to the exact audio that was analyzed; `npm run map:refresh` picks up changed files.
    if (!track.preview || previewKey(track.preview) !== row.preview_key) continue
    const song: MixSong = {
      id: row.id, title: row.title, artist: row.artist, album: row.album, bpm: row.bpm, bars: row.bars, start: row.start, gainDb: row.gain_db,
      cover: row.cover_url, colors: JSON.parse(row.colors ?? '[]'), waveform: row.waveform.toString('base64'), previewUrl: track.preview,
      notes: { start: JSON.parse(row.notes_start), end: JSON.parse(row.notes_end) },
    }
    return Response.json(song, { headers: { 'cache-control': 'no-store' } })
  }
  return fail(503, 'Several songs in a row had changed on Deezer. Run "npm run map:refresh" to update the database.')
}
