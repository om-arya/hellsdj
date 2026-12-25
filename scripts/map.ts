/**
 * Builds the song database from Deezer.
 *   npm run map:add       add songs, artists, albums or a playlist search (run it bare to see how)
 *   npm run map:refresh   redo songs analyzed by older rules or whose preview changed
 */
import { existsSync, readFileSync } from 'node:fs'
import { availableParallelism } from 'node:os'
import { Worker } from 'node:worker_threads'
import { ANALYSIS_VERSION, type Analysis } from '../lib/analysis.ts'
import { openDb } from '../lib/db.ts'
import { deezer, deezerAll, download, previewKey, type DeezerAlbum, type DeezerPlaylist, type DeezerTrack } from '../lib/deezer.ts'
import { classify, PLAYABLE, songKey } from '../lib/titles.ts'
import { checkDashes, levelOf, orExit, readOptions, within, type Options } from './args.ts'
import { canAsk, confirm } from './ask.ts'
import { explicitCopy, findAlbum, findArtist, findSong, trackKey, type Wanted } from './find.ts'

type Result = { analysis: Analysis; colors: string[] }
type Listed = { track: DeezerTrack; album: DeezerAlbum; owners?: Set<number> }
type Checked = { track: DeezerTrack; album: DeezerAlbum; status: string; result: Result | null }

const [command, ...args] = process.argv.slice(2)
const options = orExit((): Options | null => {
  if (command !== 'add') return null
  checkDashes('map:add')
  const o = readOptions('add', args)
  if (o.kind === 'search' && !canAsk()) throw new Error('--search asks before adding songs, so run it directly in a terminal.')
  return o
})

const db = orExit(() => openDb())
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
const dropClean = db.prepare(`UPDATE songs SET status = 'duplicate' WHERE status = 'ok' AND explicit = 0 AND id != @id AND song_key = @key AND version_type = @version
  AND id IN (SELECT song_id FROM song_artists WHERE position = 0 AND artist_id = @artist)`)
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
  if (status === 'ok' && track.explicit_lyrics) dropClean.run({ id: track.id, key: row.song_key, version: row.version_type, artist: credits[0].id })
})

// ---- steps
const covers = new Map<string, Promise<Uint8Array | null>>()
const getCover = (url?: string) => {
  if (!url) return Promise.resolve(null)
  if (!covers.has(url)) covers.set(url, download(url).catch(() => null))
  return covers.get(url)!
}

/** Fetches a fresh preview link and analyzes the audio, unless `wanted` turns the song down first. */
async function check(id: number, album: DeezerAlbum | null, mustCredit?: Set<number>, wanted?: (t: DeezerTrack) => boolean): Promise<Checked | null> {
  const track = await deezer<DeezerTrack>(`/track/${id}`)
  if (wanted && !wanted(track)) return null
  const release = { ...track.album, ...album }
  if (mustCredit && !(track.contributors ?? [track.artist]).some((c) => mustCredit.has(c.id))) return { track, album: release, status: 'other_artist', result: null }
  if (!track.preview) return { track, album: release, status: 'no_preview', result: null }
  const [audio, cover] = await Promise.all([download(track.preview), getCover(release.cover_medium)])
  const result = await analyzeInWorker(audio, cover, fixes[id]?.bpm)
  return { track, album: release, status: result.analysis.reject ?? 'ok', result }
}

const store = (c: Checked) => save(c.track, c.album, c.status, c.result)

const keysOf = (t: { isrc?: string | null; title: string; album?: string | null; artist: number }) =>
  [t.isrc ? `isrc:${t.isrc}` : '', `${t.artist}:${classify(t.title, t.album ?? '')}:${songKey(t.title)}`].filter(Boolean)
const trackKeys = (t: DeezerTrack, album: DeezerAlbum = t.album) => keysOf({ isrc: t.isrc, title: t.title, album: album.title, artist: t.artist.id })

/** Recordings already in the database. A clean one still lets its explicit version in. */
class Taken {
  private keys = new Map<string, boolean>()
  constructor(statuses: string) {
    for (const r of db.prepare(`SELECT s.isrc, s.title, s.album, s.explicit, sa.artist_id AS artist FROM songs s JOIN song_artists sa ON sa.song_id = s.id AND sa.position = 0
      WHERE ${statuses}`).all() as { isrc: string; title: string; album: string; explicit: number; artist: number }[]) this.add(keysOf(r), !!r.explicit)
  }
  add(keys: string[], explicit: boolean) { for (const k of keys) this.keys.set(k, explicit || !!this.keys.get(k)) }
  drop(keys: string[]) { for (const k of keys) this.keys.delete(k) }
  has(keys: string[], explicit: boolean) { return keys.some((k) => this.keys.has(k) && (k.startsWith('isrc:') || this.keys.get(k) || !explicit)) }
}
const ANALYZED = `s.status NOT IN ('duplicate', 'no_preview', 'other_artist') AND s.status NOT LIKE 'version_%'`

const idsWhere = (where: string) => new Set((db.prepare(`SELECT id FROM songs WHERE ${where}`).all() as { id: number }[]).map((r) => r.id))
const SETTLED = `status != 'other_artist' AND NOT (status = 'duplicate' AND explicit = 1)`

/** Looks up each name in turn, since some need an answer from the person. */
async function resolve<T>(names: string[], find: (name: string) => Promise<T | null>) {
  const out: T[] = []
  for (const name of names) {
    const found = await find(name)
    if (found) out.push(found)
    else { console.log(`Nothing added for "${name}".`); process.exitCode = 1 }
  }
  return out
}

async function addSongs(names: string[]) {
  const tracks = await resolve(names, findSong)
  const taken = new Taken(`s.status = 'ok'`), ids = idsWhere(`status = 'ok'`), todo: DeezerTrack[] = []
  for (const t of tracks) {
    const keys = trackKeys(t), explicit = !!t.explicit_lyrics
    if (ids.has(t.id) || taken.has(keys, explicit)) { console.log(`Already in the database: ${t.title} - ${t.artist.name}`); continue }
    taken.add(keys, explicit); todo.push(t)
  }
  await inParallel(todo, 14, async (t) => {
    const name = `${t.title} - ${t.artist.name}`
    try {
      const c = (await check(t.id, null))!
      store(c)
      if (c.status === 'ok') console.log(`Added: ${name} (${c.result!.analysis.metrics.bpm.toFixed(1)} BPM)`)
      else { console.log(`Can't be played: ${name} (${c.status.replaceAll('_', ' ')})`); process.exitCode = 1 }
    } catch (e) { console.log(`Failed: ${name}: ${e instanceof Error ? e.message : e}`); process.exitCode = 1 }
  })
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
  await addReleases([...releases.values()], false)
}

async function addReleases(releases: { album: DeezerAlbum; owners?: Set<number> }[], anyVersion: boolean) {
  const listed: Listed[] = []
  await Promise.all(releases.map(async ({ album, owners }) => {
    try {
      for (const track of await deezerAll<DeezerTrack>(`/album/${album.id}/tracks`)) listed.push({ track: { ...track, album }, album, owners })
    } catch (e) { log(`skipped release ${album.id} "${album.title}": ${e}`) }
  }))

  const known = idsWhere(anyVersion ? `${SETTLED} AND status NOT LIKE 'version_%'` : SETTLED)
  const taken = new Taken(ANALYZED)
  const explicit = new Set(listed.filter((l) => l.track.explicit_lyrics).map((l) => trackKey(l.track)))
  await Promise.all(listed.map(async (item) => {
    if (known.has(item.track.id) || explicit.has(trackKey(item.track))) return
    const copy = await explicitCopy(item.track).catch(() => null)
    if (copy) { item.track = copy; item.album = copy.album }
  }))

  // Explicit first, then the most popular copy, so duplicates fall on clean versions and lesser-known releases.
  listed.sort((a, b) => Number(!!b.track.explicit_lyrics) - Number(!!a.track.explicit_lyrics) || b.track.rank - a.track.rank || a.track.id - b.track.id)
  const todo: Listed[] = []
  const counts: Record<string, number> = {}
  const count = (k: string) => { counts[k] = (counts[k] ?? 0) + 1 }
  const seen = new Set<number>()
  for (const item of listed) {
    const { track, album } = item
    if (seen.has(track.id)) continue
    seen.add(track.id)
    if (known.has(track.id)) { count('already in database'); continue }
    const version = classify(track.title, album.title)
    if (!anyVersion && !PLAYABLE.has(version)) { save(track, album, `version_${version}`, null); count(`version_${version}`); continue }
    const keys = trackKeys(track, album)
    if (taken.has(keys, !!track.explicit_lyrics)) { save(track, album, 'duplicate', null); count('duplicate'); continue }
    if (!track.preview) { save(track, album, 'no_preview', null); count('no_preview'); continue }
    taken.add(keys, !!track.explicit_lyrics)
    todo.push(item)
  }
  log(`${seen.size} tracks listed, ${todo.length} to analyze`)
  await run(todo.map((t) => ({ id: t.track.id, title: t.track.title, album: t.album, owners: t.owners })), counts)
}

/** Playlists for each search in Deezer's order, taking turns between searches. */
async function* playlists(searches: string[]) {
  const seen = new Set<number>()
  let open = searches.map((q) => ({ next: `/search/playlist?limit=50&q=${encodeURIComponent(q)}` as string | undefined, ready: [] as DeezerPlaylist[] }))
  while (open.length) {
    for (const s of open) {
      while (!s.ready.length && s.next) {
        const page: { data: DeezerPlaylist[]; next?: string } = await deezer(s.next)
        s.ready = page.data.filter((p) => p.nb_tracks && !seen.has(p.id))
        s.next = page.next?.replace(/^http:/, 'https:')
      }
      const p = s.ready.shift()
      if (p && !seen.has(p.id)) { seen.add(p.id); yield p }
    }
    open = open.filter((s) => s.ready.length || s.next)
  }
}

async function addSearch({ names, year, bpm, popularity, perArtist, limit }: Options) {
  const known = idsWhere(SETTLED), taken = new Taken(ANALYZED), seen = new Set<number>()
  const added: Checked[] = [], leftOut: Checked[] = [], perName = new Map<number, number>()
  const popular = (t: DeezerTrack) => !popularity || popularity.includes(levelOf(t.rank))
  const fits = (t: DeezerTrack) => popular(t) && (!year || within(Number(t.release_date?.slice(0, 4)) || -1, year))
  const source = playlists(names), most = Math.max(1000, limit * 40)
  let waiting: DeezerTrack[] = [], tried = 0, opened = 0, failed = 0

  while (added.length < limit && tried < most) {
    const size = Math.min(28, Math.max(8, Math.ceil((limit - added.length) * 1.3))), inBatch = new Map<number, number>()
    const batch: DeezerTrack[] = [], later: DeezerTrack[] = []
    for (const t of waiting) {
      if (taken.has(trackKeys(t), !!t.explicit_lyrics)) continue
      const have = perName.get(t.artist.id) ?? 0, using = inBatch.get(t.artist.id) ?? 0
      if (have >= perArtist) continue
      if (batch.length >= size || have + using >= perArtist) { later.push(t); continue }
      taken.add(trackKeys(t), !!t.explicit_lyrics)
      inBatch.set(t.artist.id, using + 1)
      batch.push(t)
    }
    waiting = later
    if (!batch.length) {
      const { value: list } = await source.next()
      if (!list) break
      const tracks = await deezerAll<DeezerTrack>(`/playlist/${list.id}/tracks`).catch(() => [])
      opened++
      for (const t of tracks) {
        if (seen.has(t.id) || known.has(t.id)) continue
        seen.add(t.id)
        if (!t.preview || (!popular(t) && (t.explicit_lyrics || !t.explicit_content_lyrics)) || !PLAYABLE.has(classify(t.title, t.album.title))) continue
        waiting.push(t)
      }
      log(`${added.length} of ${limit} found; opened "${list.title}" (${list.nb_tracks} songs)`)
      continue
    }
    const checked = await Promise.all(batch.map(async (t) => {
      try {
        const copy = await explicitCopy(t)
        if (copy) {
          if (known.has(copy.id) || taken.has(trackKeys(copy), true)) return null
          taken.add(trackKeys(copy), true)
        }
        const c = await check((copy ?? t).id, null, undefined, fits)
        // Another copy of the song may still fit the year or popularity.
        if (!c) taken.drop(trackKeys(copy ?? t))
        return c
      } catch { failed++; return null }
    }))
    tried += batch.length
    for (const c of checked) {
      if (!c) continue
      if (c.status !== 'ok') { leftOut.push(c); continue }
      if (added.length >= limit || !within(c.result!.analysis.metrics.bpm, bpm)) continue
      added.push(c)
      perName.set(c.track.artist.id, (perName.get(c.track.artist.id) ?? 0) + 1)
    }
  }

  if (failed) log(`${failed} songs couldn't be checked`)
  if (!added.length) { console.log(`No new songs found in ${opened} playlists.`); process.exitCode = 1; return }
  console.log()
  for (const { track: t, result } of added) console.log(`  ${result!.analysis.metrics.bpm.toFixed(0).padStart(3)} BPM  ${t.release_date?.slice(0, 4) ?? '    '}  ${levelOf(t.rank).padEnd(11)}  ${t.title} - ${t.artist.name}`)
  console.log()
  if (added.length < limit) console.log(tried >= most ? `Stopped after trying ${tried} songs.` : `That's every match in the ${opened} playlists Deezer found.`)
  if (!await confirm(`Add ${added.length === 1 ? 'this song' : `these ${added.length} songs`}?`)) { console.log('Nothing was added.'); return }
  db.transaction(() => [...added, ...leftOut].forEach(store))()
  console.log(`Added ${added.length} song${added.length === 1 ? '' : 's'}.`)
}

async function run(items: { id: number; title: string; album: DeezerAlbum | null; owners?: Set<number> }[], counts: Record<string, number> = {}) {
  let done = 0
  await inParallel(items, 14, async (t) => {
    let status: string
    try {
      const c = (await check(t.id, t.album, t.owners))!
      store(c)
      status = c.status
    } catch (e) { status = 'failed'; log(`failed ${t.id} "${t.title}": ${e instanceof Error ? e.message : e}`) }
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

try {
  if (command === 'refresh') await refresh()
  else if (options?.kind === 'song') await addSongs(options.names)
  else if (options?.kind === 'artist') await resolve(options.names, findArtist).then((w) => w.length ? addArtists(w) : undefined)
  else if (options?.kind === 'album') await resolve(options.names, findAlbum).then((a) => a.length ? addReleases(a.map((album) => ({ album })), true) : undefined)
  else if (options?.kind === 'search') await addSearch(options)
  else throw new Error('Usage: map.ts add | refresh')
} catch (e) {
  console.error(e instanceof Error ? e.message : e)
  process.exitCode = 1
} finally {
  await Promise.all(pool.map((w) => w.terminate()))
  db.pragma('optimize')
  db.close()
}
