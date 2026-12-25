import Database from 'better-sqlite3'
import { existsSync, mkdirSync, statSync } from 'node:fs'
import { basename, dirname, join, relative } from 'node:path'

/** A name means a file in data/; anything with a slash is used as a path. */
export const dbPath = (name = 'hellsdj') => (name.includes('/') ? name : join(process.cwd(), 'data', `${name.replace(/\.db$/, '')}.db`))
export const DB_PATH = dbPath(process.env.DB || undefined)

const SCHEMA = `
CREATE TABLE IF NOT EXISTS artists (
  id INTEGER PRIMARY KEY,              -- Deezer artist ID
  name TEXT NOT NULL,
  canonical_id INTEGER NOT NULL        -- same as id, unless this profile is a second page for one artist
);
CREATE TABLE IF NOT EXISTS songs (
  id INTEGER PRIMARY KEY,              -- Deezer track ID
  status TEXT NOT NULL,                -- 'ok', or why the song was left out
  title TEXT NOT NULL,
  version_type TEXT NOT NULL,
  song_key TEXT NOT NULL,
  isrc TEXT,
  album_id INTEGER, album TEXT, release_date TEXT,
  duration INTEGER, rank INTEGER, explicit INTEGER,
  cover_url TEXT, colors TEXT,         -- JSON array of hex colors, strongest first
  preview_key TEXT,                    -- names the exact audio file that was analyzed
  bpm REAL, first_beat REAL, first_bar REAL, bars INTEGER, start REAL, gain_db REAL,
  waveform BLOB,                       -- 2 bytes per 20 ms: peak level, bass share
  grid_fit REAL, hit_rate REAL, drift REAL, octave_bpm REAL, octave_ratio REAL, meter3 REAL, meter4 REAL,
  bar_scores TEXT,                     -- JSON: every bar considered as a start, with its score
  bass_start REAL, bass_end REAL,      -- share of the sound that is low end, in the bars where the clip fades in and out
  notes_start TEXT, notes_end TEXT,    -- JSON: strength of the 12 notes in the same bars
  analysis_version INTEGER, analyzed_at TEXT
);
CREATE TABLE IF NOT EXISTS song_artists (
  song_id INTEGER NOT NULL REFERENCES songs(id) ON DELETE CASCADE,
  artist_id INTEGER NOT NULL REFERENCES artists(id),
  position INTEGER NOT NULL,
  PRIMARY KEY (song_id, artist_id)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS songs_by_bpm ON songs(status, bpm);
CREATE INDEX IF NOT EXISTS songs_by_isrc ON songs(isrc);
CREATE INDEX IF NOT EXISTS songs_by_artist ON song_artists(artist_id, song_id);
`

export type Db = Database.Database

/** Only `npm run db -- init` creates databases. */
export function createDb(path: string): Db {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true })
  const db = new Database(path)
  db.pragma('foreign_keys = ON')
  db.exec(SCHEMA)
  return db
}

export function openDb(path = DB_PATH, readonly = false): Db {
  const near = relative(process.cwd(), path), shown = near.startsWith('..') ? path : near
  const name = path === dbPath() ? '' : path === dbPath(basename(path)) ? ` --name ${basename(path, '.db')}` : null
  const init = name === null ? 'Create one in data/ with: npm run db -- init --name <name>' : `Create it with: npm run db -- init${name}`
  if (!existsSync(path) || !statSync(path).size) throw new Error(`There is no database at ${shown}. ${init}`)
  const db = new Database(path, { readonly, fileMustExist: true })
  if (!db.prepare(`SELECT 1 FROM sqlite_master WHERE name = 'songs'`).get()) { db.close(); throw new Error(`${shown} is not a hellsdj database.`) }
  if (!readonly) db.pragma('foreign_keys = ON')
  return db
}

export interface Candidate { id: number; bpm: number; artists: number[]; bassStart: number; bassEnd: number }

/** Every playable song whose tempo is inside a range, with the artists credited on it. */
export function songsInRange(db: Db, lo: number, hi: number): Candidate[] {
  const rows = db.prepare(`
    SELECT s.id, s.bpm, s.bass_start AS bassStart, s.bass_end AS bassEnd, group_concat(DISTINCT a.canonical_id) AS artists
    FROM songs s JOIN song_artists sa ON sa.song_id = s.id JOIN artists a ON a.id = sa.artist_id
    WHERE s.status = 'ok' AND s.bpm BETWEEN ? AND ?
    GROUP BY s.id ORDER BY s.id`).all(lo, hi) as (Omit<Candidate, 'artists'> & { artists: string })[]
  return rows.map((r) => ({ ...r, artists: r.artists.split(',').map(Number) }))
}

export interface SongRow {
  id: number; title: string; album: string; bpm: number; bars: number; start: number; gain_db: number
  cover_url: string; colors: string; preview_key: string; waveform: Buffer; artist: string; notes_start: string; notes_end: string
}

export function getSong(db: Db, id: number) {
  return db.prepare(`
    SELECT s.*, (SELECT group_concat(name, ', ') FROM (
      SELECT a.name FROM song_artists sa JOIN artists a ON a.id = sa.artist_id WHERE sa.song_id = s.id ORDER BY sa.position)) AS artist
    FROM songs s WHERE s.id = ?`).get(id) as SongRow | undefined
}
