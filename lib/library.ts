import type { Db } from './db.ts'
import { plain, titleKey } from './names.ts'

export interface Entry {
  id: number; status: string; title: string; album: string; album_id: number; song_key: string; isrc: string | null
  bpm: number | null; rank: number; release_date: string | null; version_type: string
  artists: { id: number; canonical: number; name: string }[]
}

export function readLibrary(db: Db): Entry[] {
  const rows = db.prepare(`SELECT s.id, status, title, album, album_id, song_key, isrc, bpm, rank, release_date, version_type,
    (SELECT json_group_array(json_object('id', a.id, 'canonical', a.canonical_id, 'name', a.name) ORDER BY sa.position) FROM song_artists sa JOIN artists a ON a.id = sa.artist_id WHERE sa.song_id = s.id) AS artists
    FROM songs s ORDER BY title COLLATE NOCASE, s.id`).all() as (Omit<Entry, 'artists'> & { artists: string })[]
  return rows.map((r) => ({ ...r, artists: JSON.parse(r.artists) }))
}

export const by = (e: Entry) => e.artists.map((a) => a.name).join(', ')
export const credits = (e: Entry, artist: string) => e.artists.some((a) => plain(a.name) === plain(artist))
export const sameTitle = (e: Entry, title: string) => titleKey(e.title, e.album) === titleKey(title)

/** The chosen entries plus every other copy of the same recordings, so nothing blocks adding them again. */
export function withCopies(all: Entry[], chosen: Entry[]): Entry[] {
  const keys = (e: Entry) => [e.isrc && `isrc:${e.isrc}`, e.artists[0] && `${e.artists[0].id}:${e.version_type}:${e.song_key}`].filter(Boolean)
  const ids = new Set(chosen.map((e) => e.id)), copies = all.filter((e) => e.status === 'ok' || e.status === 'duplicate')
  const wanted = new Set(chosen.flatMap(keys))
  for (let size = -1; size !== ids.size;) {
    size = ids.size
    for (const e of copies) if (!ids.has(e.id) && keys(e).some((k) => wanted.has(k))) { ids.add(e.id); keys(e).forEach((k) => wanted.add(k)) }
  }
  return all.filter((e) => ids.has(e.id))
}

export function removeEntries(db: Db, entries: Entry[]) {
  const song = db.prepare('DELETE FROM songs WHERE id = ?')
  const artist = db.prepare('DELETE FROM artists WHERE id = ? AND id NOT IN (SELECT artist_id FROM song_artists)')
  db.transaction(() => {
    for (const e of entries) song.run(e.id)
    for (const id of new Set(entries.flatMap((e) => e.artists.map((a) => a.id)))) artist.run(id)
  })()
}
