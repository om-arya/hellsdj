/** Developer lookups: npm run db -- init [--name x] | artist "Name" | bpm 120-128 | song 123 | left-out | stats */
import { existsSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { createDb, openDb } from '../lib/db.ts'
import { checkDashes, orExit } from './args.ts'

const [command = 'stats', ...rest] = process.argv.slice(2)

function init() {
  checkDashes('db', ['name'])
  const { name = 'hellsdj' } = parseArgs({ args: rest, options: { name: { type: 'string' } } }).values
  if (!/^[\w-][\w.-]*$/.test(name)) throw new Error('A database name can use letters, numbers, dots, dashes and underscores.')
  const file = join('data', `${name.replace(/\.db$/, '')}.db`)
  if (existsSync(file) && statSync(file).size) {
    const old = openDb(join(process.cwd(), file), true), { n } = old.prepare(`SELECT count(*) AS n FROM songs WHERE status = 'ok'`).get() as { n: number }
    old.close()
    throw new Error(`${file} already exists, with ${n} playable songs. Delete or rename it first, or choose another --name.`)
  }
  createDb(file).close()
  console.log(`Created ${file}, with no songs yet.`)
  const short = name.replace(/\.db$/, '')
  if (short !== 'hellsdj') console.log(`To use it, put DB=${short} in front of a command:\n  DB=${short} npm run map:add -- "Title - Artist"\n  DB=${short} npm run dev`)
}

if (command === 'init') {
  orExit(init)
  process.exit()
}

const db = orExit(() => openDb(undefined, true))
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
  console.log('Usage: npm run db -- init [--name x] | artist "Name" | bpm 120-128 | song 123 | left-out | stats')
}
db.close()
