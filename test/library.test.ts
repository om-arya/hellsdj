import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { existsSync } from 'node:fs'
import { createDb, dbPath, openDb } from '../lib/db.ts'
import { readLibrary, removeEntries, withCopies } from '../lib/library.ts'
import { plain, readName, titleKey } from '../lib/names.ts'
import { checkDashes, levelOf, readOptions } from '../scripts/args.ts'

describe('names', () => {
  it('finds a database by name or path', () => {
    assert.match(dbPath(), /\/data\/hellsdj\.db$/)
    assert.match(dbPath('hellsdj.local'), /\/data\/hellsdj\.local\.db$/)
    assert.equal(dbPath('techno.db'), dbPath('techno'))
    assert.equal(dbPath('/tmp/x.db'), '/tmp/x.db')
  })
  it('reads the artist after the last dash, then tries the whole text as a title', () => {
    assert.deepEqual(readName('754 - Alternate - Cece Natalie'), [{ title: '754 - Alternate', artist: 'Cece Natalie' }, { title: '754 - Alternate - Cece Natalie', artist: null }])
    assert.deepEqual(readName('Often'), [{ title: 'Often', artist: null }])
  })
  it('ignores accents, case and punctuation', () => {
    assert.equal(plain('ZØMB'), plain('zomb'))
    assert.equal(titleKey('El Perdón'), titleKey('el perdon'))
    assert.equal(titleKey('HUMBLE.'), titleKey('Humble (Explicit)'))
  })
  it('keeps versions apart', () => {
    assert.notEqual(titleKey('Often'), titleKey('Often (Kygo Remix)'))
    assert.notEqual(titleKey('Often'), titleKey('Often', 'Hits (Slowed)'))
  })
})

describe('opening a database', () => {
  it('never creates a missing one', () => {
    assert.throws(() => openDb(dbPath('no-such-db')), /npm run db -- init --name no-such-db/)
    assert.throws(() => openDb('/tmp/no-such-db.db'), /There is no database/)
    assert.ok(!existsSync(dbPath('no-such-db')))
  })
})

describe('command options', () => {
  it('adds songs unless told otherwise', () => {
    assert.deepEqual(readOptions('add', ['A - B', 'C - D']), { kind: 'song', names: ['A - B', 'C - D'], year: undefined, bpm: undefined, popularity: undefined, perArtist: 3, limit: 50 })
    assert.equal(readOptions('add', ['--artist', 'A', 'B']).kind, 'artist')
  })
  it('reads search filters', () => {
    const o = readOptions('add', ['--search', 'tech house', '--year', '2020-', '--bpm', '128', '--popularity', 'hits,known', '--per-artist', '1', '--limit', '20'])
    assert.deepEqual(o, { kind: 'search', names: ['tech house'], year: [2020, Infinity], bpm: [127.5, 128.5], popularity: ['hits', 'known'], perArtist: 1, limit: 20 })
  })
  it('refuses unclear combinations', () => {
    for (const args of [[], ['--artist'], ['--artist', '--album', 'A'], ['A - B', '--year', '2020'], ['--search'], ['--search', 'x', '--year', '2024-2020'], ['--search', 'x', '--popularity', 'big'], ['--search', 'x', '--limit', '0'], ['--nope', 'x']])
      assert.throws(() => readOptions('add', args), Error, args.join(' '))
    assert.throws(() => readOptions('remove', ['--search']))
    assert.throws(() => readOptions('remove', ['--search', 'x', '--limit', '5']))
    assert.equal(readOptions('remove', ['--search', '--year', '2010']).kind, 'search')
  })
  it('notices flags that npm kept', () => {
    assert.throws(() => checkDashes('map:add', undefined, { npm_config_per_artist: '2' }), /--per-artist/)
    checkDashes('map:add', undefined, {})
  })
  it('sorts popularity into levels', () => assert.deepEqual([0, 199_999, 200_000, 699_999, 700_000].map(levelOf), ['underground', 'underground', 'known', 'known', 'hits']))
})

describe('removing songs', () => {
  const library = () => {
    const db = createDb(':memory:')
    for (const id of [1, 2]) db.prepare('INSERT INTO artists VALUES (?, ?, ?)').run(id, 'a' + id, id)
    const song = db.prepare(`INSERT INTO songs (id, status, title, version_type, song_key, isrc) VALUES (?, ?, ?, 'original', ?, ?)`)
    const credit = db.prepare('INSERT INTO song_artists VALUES (?, ?, 0)')
    for (const [id, status, title, isrc, artist] of [[10, 'ok', 'x', 'I1', 1], [11, 'duplicate', 'x', 'I2', 1], [12, 'duplicate', 'y', 'I1', 2], [13, 'ok', 'x', 'I3', 2], [14, 'poor_grid', 'z', 'I1', 2]] as const) {
      song.run(id, status, title, title, isrc); credit.run(id, artist)
    }
    return db
  }
  it('takes every copy of a recording along, but not other songs', () => {
    const all = readLibrary(library())
    assert.deepEqual(withCopies(all, all.filter((e) => e.id === 10)).map((e) => e.id).sort(), [10, 11, 12])
    assert.deepEqual(withCopies(all, all.filter((e) => e.id === 11)).map((e) => e.id).sort(), [10, 11, 12])
  })
  it('forgets artists with nothing left', () => {
    const db = library(), all = readLibrary(db)
    removeEntries(db, all.filter((e) => e.artists[0].id === 1))
    assert.deepEqual(readLibrary(db).map((e) => e.id).sort(), [12, 13, 14])
    assert.deepEqual(db.prepare('SELECT id FROM artists').all(), [{ id: 2 }])
  })
})
