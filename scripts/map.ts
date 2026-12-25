/**
 * Builds the song database from Deezer.
 *   npm run map:add -- "Artist name"      add one artist (or several, or Deezer artist IDs; join two profiles with "+")
 *   npm run map:refresh                   redo songs analyzed by older rules or whose preview changed
 */
import { existsSync, readFileSync } from 'node:fs'
import { availableParallelism } from 'node:os'
import { Worker } from 'node:worker_threads'
import { ANALYSIS_VERSION, type Analysis } from '../lib/analysis.ts'
import { openDb } from '../lib/db.ts'
import { deezer, deezerAll, download, previewKey, type DeezerAlbum, type DeezerArtist, type DeezerTrack } from '../lib/deezer.ts'
import { classify, PLAYABLE, songKey } from '../lib/titles.ts'

type Wanted = { name: string; ids: number[] }
type Result = { analysis: Analysis; colors: string[] }

const db = openDb()
const fixesFile = new URL('../data/tempo-fixes.json', import.meta.url)
const fixes: Record<string, { bpm: number }> = existsSync(fixesFile) ? JSON.parse(readFileSync(fixesFile, 'utf8')) : {}
const started = Date.now()
const log = (s: string) => console.log(`[${((Date.now() - started) / 1000).toFixed(0).padStart(3)}s] ${s}`)

// ---- worker pool
const idle: Worker[] = []
const queue: { job: object; done: (r: Result) => void; fail: (e: Error) => void }[] = []
const pool = Array.from({ length: Math.max(1, availableParallelism() - 2) }, () => new Worker(new URL('./analyze-worker.ts', import.meta.url)))
function pump() {
  while (idle.length && queue.length) {
    const w = idle.pop()!, { job, done, fail } = queue.shift()!
    const finish = (m: Result & { error?: string }) => {
      w.off('error', fail)
      idle.push(w)
      if (m.error) fail(new Error(m.error))
      else done(m)
      pump()
    }
    w.once('message', finish)
    w.once('error', fail)
    w.postMessage(job)
  }
}
idle.push(...pool)
const analyzeInWorker = (audio: Uint8Array, cover: Uint8Array | null, bpm?: number) =>
  new Promise<Result>((done, fail) => { queue.push({ job: { audio, cover, bpm }, done, fail }); pump() })

async function inParallel<T>(items: T[], n: number, fn: (item: T) => Promise<void>) {
  let i = 0
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (i < items.length) await fn(items[i++]) }))
}

// ---- database writes
const putArtist = db.prepare(`INSERT INTO artists (id, name, canonical_id) VALUES (@id, @name, @canonical)
  ON CONFLICT(id) DO UPDATE SET name = excluded.name, canonical_id = CASE WHEN @force THEN excluded.canonical_id ELSE canonical_id END`)
const COLUMNS = ['id', 'status', 'title', 'version_type', 'song_key', 'isrc', 'album_id', 'album', 'release_date', 'duration', 'rank', 'explicit', 'cover_url', 'colors',
  'preview_key', 'bpm', 'first_beat', 'first_bar', 'bars', 'start', 'gain_db', 'waveform', 'grid_fit', 'hit_rate', 'drift', 'octave_bpm', 'octave_ratio', 'meter3', 'meter4',
  'bar_scores', 'bass_start', 'bass_end', 'notes_start', 'notes_end', 'analysis_version', 'analyzed_at']
const putSong = db.prepare(`INSERT INTO songs (${COLUMNS.join(', ')}) VALUES (${COLUMNS.map((c) => '@' + c).join(', ')})
  ON CONFLICT(id) DO UPDATE SET ${COLUMNS.slice(1).map((c) => `${c} = excluded.${c}`).join(', ')}`)
const clearCredits = db.prepare('DELETE FROM song_artists WHERE song_id = ?')
const putCredit = db.prepare('INSERT OR IGNORE INTO song_artists (song_id, artist_id, position) VALUES (?, ?, ?)')

const save = db.transaction((track: DeezerTrack, album: DeezerAlbum, status: string, result: Result | null) => {
  const a = result?.analysis, m = a?.metrics
  const row: Record<string, unknown> = Object.fromEntries(COLUMNS.map((c) => [c, null]))
  Object.assign(row, {
    id: track.id, status, title: track.title, version_type: classify(track.title, album.title), song_key: songKey(track.title), isrc: track.isrc,
    album_id: album.id, album: album.title, release_date: track.release_date ?? album.release_date ?? null, duration: track.duration, rank: track.rank,
    explicit: track.explicit_lyrics ? 1 : 0, cover_url: album.cover_xl ?? album.cover_big ?? null, colors: result ? JSON.stringify(result.colors) : null,
    preview_key: track.preview ? previewKey(track.preview) : null, analysis_version: ANALYSIS_VERSION, analyzed_at: new Date().toISOString(),
  })
  if (a && m && m.bpm) {
    Object.assign(row, {
      bpm: m.bpm, first_beat: a.firstBeat, first_bar: a.firstBar, bars: a.bars, start: a.start, gain_db: a.gainDb, waveform: Buffer.from(a.waveform),
      grid_fit: m.gridFit, hit_rate: m.hitRate, drift: m.drift, octave_bpm: m.octaveBpm || null, octave_ratio: m.octaveRatio || null,
      bass_start: a.bassStart, bass_end: a.bassEnd, notes_start: a.notesStart && JSON.stringify(a.notesStart), notes_end: a.notesEnd && JSON.stringify(a.notesEnd), meter3: m.meter3, meter4: m.meter4, bar_scores: JSON.stringify(a.barScores.map((b) => ({ ...b, time: +b.time.toFixed(4), loudness: +b.loudness.toFixed(3), bass: +b.bass.toFixed(3), rise: +b.rise.toFixed(3) }))),
    })
  }
  putSong.run(row)
  clearCredits.run(track.id)
  const credits = track.contributors?.length ? track.contributors : [track.artist]
  credits.forEach((c, i) => {
    putArtist.run({ id: c.id, name: c.name, canonical: c.id, force: 0 })
    putCredit.run(track.id, c.id, i)
  })
})

// ---- steps
const covers = new Map<string, Promise<Uint8Array | null>>()
const getCover = (url?: string) => {
  if (!url) return Promise.resolve(null)
  if (!covers.has(url)) covers.set(url, download(url).catch(() => null))
  return covers.get(url)!
}

/** Fetches a fresh preview link, analyzes the audio and stores the result. Returns the status. */
async function process1(id: number, album: DeezerAlbum | null, mustCredit?: Set<number>) {
  const track = await deezer<DeezerTrack>(`/track/${id}`)
  const release = { ...track.album, ...album }
  if (mustCredit && !(track.contributors ?? [track.artist]).some((c) => mustCredit.has(c.id))) { save(track, release, 'other_artist', null); return 'other_artist' }
  if (!track.preview) { save(track, release, 'no_preview', null); return 'no_preview' }
  const [audio, cover] = await Promise.all([download(track.preview), getCover(release.cover_medium)])
  const result = await analyzeInWorker(audio, cover, fixes[id]?.bpm)
  const status = result.analysis.reject ?? 'ok'
  save(track, release, status, result)
  return status
}

async function resolveArtist(arg: string): Promise<Wanted> {
  if (/^\d+(\+\d+)*$/.test(arg)) {
    const ids = arg.split('+').map(Number)
    return { name: (await deezer<DeezerArtist>(`/artist/${ids[0]}`)).name, ids }
  }
  const same = (s: string) => s.toLowerCase().normalize('NFKC').replace(/[^\p{L}\p{N}]/gu, '')
  const found = (await deezer<{ data: DeezerArtist[] }>(`/search/artist?limit=50&q=${encodeURIComponent(arg)}`)).data
  const exact = found.filter((a) => same(a.name) === same(arg)).sort((a, b) => (b.nb_fan ?? 0) - (a.nb_fan ?? 0))
  const serious = exact.filter((a) => (a.nb_fan ?? 0) * 20 > (exact[0].nb_fan ?? 0) && (a.nb_album ?? 0) > 0)
  if (serious.length === 1 || (exact.length === 1)) return { name: (serious[0] ?? exact[0]).name, ids: [(serious[0] ?? exact[0]).id] }
  const options = (serious.length ? serious : found.slice(0, 6)).map((a) => `  ${a.id}  ${a.name}, ${a.nb_fan} fans, ${a.nb_album} releases`).join('\n')
  throw new Error(`"${arg}" ${serious.length ? 'matches several Deezer profiles' : 'has no exact match on Deezer'}. Run again with an ID (join two profiles of one artist with "+"):\n${options}`)
}

async function addArtists(wanted: Wanted[]) {
  for (const w of wanted) w.ids.forEach((id) => putArtist.run({ id, name: w.name, canonical: w.ids[0], force: 1 }))
  const releases = new Map<number, { album: DeezerAlbum; owners: Set<number> }>()
  await Promise.all(wanted.flatMap((w) => w.ids.map(async (id) => {
    for (const album of await deezerAll<DeezerAlbum>(`/artist/${id}/albums`)) {
      const r = releases.get(album.id) ?? { album, owners: new Set<number>() }
      w.ids.forEach((i) => r.owners.add(i))
      releases.set(album.id, r)
    }
  })))
  log(`${releases.size} releases by ${wanted.length} artist${wanted.length > 1 ? 's' : ''}`)

  const listed: { track: DeezerTrack; album: DeezerAlbum; owners: Set<number> }[] = []
  await Promise.all([...releases.values()].map(async ({ album, owners }) => {
    try {
      for (const track of await deezerAll<DeezerTrack>(`/album/${album.id}/tracks`)) listed.push({ track, album, owners })
    } catch (e) { log(`skipped release ${album.id} "${album.title}": ${e}`) }
  }))

  const known = new Set((db.prepare('SELECT id FROM songs').all() as { id: number }[]).map((r) => r.id))
  const taken = new Set<string>()
  const keysOf = (t: { isrc?: string | null; title: string; artist: number }) => [t.isrc ? `isrc:${t.isrc}` : '', `${t.artist}:${songKey(t.title)}`].filter(Boolean)
  for (const r of db.prepare(`SELECT s.isrc, s.title, sa.artist_id AS artist FROM songs s JOIN song_artists sa ON sa.song_id = s.id AND sa.position = 0
    WHERE s.status NOT IN ('duplicate', 'no_preview', 'other_artist') AND s.version_type IN ('original', 'remix')`).all() as { isrc: string; title: string; artist: number }[]) keysOf(r).forEach((k) => taken.add(k))

  // Most popular copy first, so duplicates fall on the lesser-known releases.
  listed.sort((a, b) => b.track.rank - a.track.rank || a.track.id - b.track.id)
  const todo: typeof listed = []
  const counts: Record<string, number> = {}
  const count = (k: string) => { counts[k] = (counts[k] ?? 0) + 1 }
  const seen = new Set<number>()
  for (const item of listed) {
    const { track, album } = item
    if (seen.has(track.id)) continue
    seen.add(track.id)
    if (known.has(track.id)) { count('already in database'); continue }
    const version = classify(track.title, album.title)
    if (!PLAYABLE.has(version)) { save(track, album, `version_${version}`, null); count(`version_${version}`); continue }
    const keys = keysOf({ isrc: track.isrc, title: track.title, artist: track.artist.id })
    if (keys.some((k) => taken.has(k))) { save(track, album, 'duplicate', null); count('duplicate'); continue }
    if (!track.preview) { save(track, album, 'no_preview', null); count('no_preview'); continue }
    keys.forEach((k) => taken.add(k))
    todo.push(item)
  }
  log(`${seen.size} tracks listed, ${todo.length} to analyze`)
  await run(todo.map((t) => ({ id: t.track.id, title: t.track.title, album: t.album, owners: t.owners })), counts)
}

async function run(items: { id: number; title: string; album: DeezerAlbum | null; owners?: Set<number> }[], counts: Record<string, number> = {}) {
  let done = 0
  await inParallel(items, 14, async (t) => {
    let status: string
    try { status = await process1(t.id, t.album, t.owners) } catch (e) { status = 'failed'; log(`failed ${t.id} "${t.title}": ${e instanceof Error ? e.message : e}`) }
    counts[status] = (counts[status] ?? 0) + 1
    if (++done % 100 === 0) log(`${done} of ${items.length} analyzed`)
  })
  log('done: ' + Object.entries(counts).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v}`).join(', '))
  if (counts.failed) { console.log('Failed songs were not stored. Run the same command again to retry them.'); process.exitCode = 1 }
}

async function refresh() {
  const rows = db.prepare(`SELECT id, title, bpm, preview_key, analysis_version FROM songs
    WHERE status NOT LIKE 'version_%' AND status NOT IN ('duplicate', 'other_artist')`).all() as { id: number; title: string; bpm: number | null; preview_key: string | null; analysis_version: number }[]
  const wrongTempo = (r: { id: number; bpm: number | null }) => fixes[r.id] && Math.abs((r.bpm ?? 0) / fixes[r.id].bpm - 1) > 0.02
  const stale = rows.filter((r) => r.analysis_version !== ANALYSIS_VERSION || !r.preview_key || wrongTempo(r))
  const current = rows.filter((r) => !stale.includes(r))
  log(`${stale.length} songs need new analysis; checking ${current.length} others for changed previews`)
  await inParallel(current, 24, async (r) => {
    const t = await deezer<DeezerTrack>(`/track/${r.id}`).catch(() => null)
    if (t && (t.preview ? previewKey(t.preview) : null) !== r.preview_key) stale.push(r)
  })
  await run(stale.map((r) => ({ id: r.id, title: r.title, album: null })))
}

const [command, ...args] = process.argv.slice(2)
try {
  if (command === 'refresh') await refresh()
  else if (command === 'add' && args.length) await addArtists(await Promise.all(args.map(resolveArtist)))
  else throw new Error('Usage: npm run map:add -- "Artist name" ["Another artist"]')
} catch (e) {
  console.error(e instanceof Error ? e.message : e)
  process.exitCode = 1
} finally {
  await Promise.all(pool.map((w) => w.terminate()))
  db.pragma('optimize')
  db.close()
}
