/** Developer lookups: npm run db -- artist "Name" | bpm 120-128 | song 123 | left-out | stats */
import { openDb } from '../lib/db.ts'

const db = openDb(undefined, true)
const [command = 'stats', ...rest] = process.argv.slice(2)
const arg = rest.join(' ')
const ARTISTS = `(SELECT group_concat(name, ', ') FROM (SELECT a.name FROM song_artists x JOIN artists a ON a.id = x.artist_id WHERE x.song_id = s.id ORDER BY x.position))`
const list = (rows: Record<string, unknown>[]) => (rows.length ? console.table(rows) : console.log('Nothing found.'))

if (command === 'artist') {
  list(db.prepare(`SELECT s.id, round(s.bpm, 2) AS bpm, s.bars, s.status, s.title, ${ARTISTS} AS artists FROM songs s
    WHERE s.status != 'duplicate' AND s.id IN (SELECT song_id FROM song_artists sa JOIN artists a ON a.id = sa.artist_id
      WHERE a.canonical_id IN (SELECT canonical_id FROM artists WHERE name = @q COLLATE NOCASE OR id = @q)) ORDER BY s.status != 'ok', s.bpm`).all({ q: arg }) as [])
} else if (command === 'bpm') {
  const [lo, hi = lo] = arg.split('-').map(Number)
  list(db.prepare(`SELECT s.id, round(s.bpm, 2) AS bpm, s.bars, s.title, ${ARTISTS} AS artists FROM songs s
    WHERE s.status = 'ok' AND s.bpm BETWEEN ? AND ? ORDER BY s.bpm`).all(lo - (lo === hi ? 0.5 : 0), hi + (lo === hi ? 0.5 : 0)) as [])
} else if (command === 'song') {
  const s = db.prepare(`SELECT s.*, ${ARTISTS} AS artists FROM songs s WHERE id = ?`).get(Number(arg)) as Record<string, unknown> | undefined
  if (!s) console.log('Nothing found.')
  else {
    console.log({ ...s, waveform: s.waveform ? `${(s.waveform as Buffer).length} bytes` : null, bar_scores: undefined })
    if (s.bar_scores) console.table(JSON.parse(s.bar_scores as string))
  }
} else if (command === 'left-out') {
  list(db.prepare(`SELECT status AS reason, count(*) AS songs FROM songs WHERE status != 'ok' GROUP BY status ORDER BY songs DESC`).all() as [])
} else if (command === 'stats') {
  const n = db.prepare(`SELECT count(*) AS n FROM songs WHERE status = 'ok'`).get() as { n: number }
  console.log(`${n.n} playable songs`)
  list(db.prepare(`SELECT CAST(s.bpm / 5 AS INTEGER) * 5 AS from_bpm, count(DISTINCT s.id) AS songs, count(DISTINCT a.canonical_id) AS artists
    FROM songs s JOIN song_artists sa ON sa.song_id = s.id JOIN artists a ON a.id = sa.artist_id WHERE s.status = 'ok' GROUP BY 1 ORDER BY 1`).all() as [])
} else {
  console.log('Usage: npm run db -- artist "Name" | bpm 120-128 | song 123 | left-out | stats')
}
db.close()
