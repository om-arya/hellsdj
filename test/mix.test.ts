import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { Candidate } from '../lib/db.ts'
import { createDb, songsInRange } from '../lib/db.ts'
import { keyShift } from '../lib/key.ts'
import { morph } from '../lib/morph.ts'
import { ARTIST_GAP, pickSong } from '../lib/picker.ts'
import { fadeCurves, glideBeats, glideSeconds, incomingShare } from '../lib/timing.ts'
import { classify, songKey } from '../lib/titles.ts'
import { Limiter } from '../public/limiter.js'
import { drums, SR } from './drums.ts'

const random = (seed: number) => () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x80000000)

describe('song picker', () => {
  const library = (artists: number, each: number, bpm: (a: number, i: number) => number): Candidate[] =>
    Array.from({ length: artists * each }, (_, n) => ({ id: n + 1, bpm: bpm(n % artists, Math.floor(n / artists)), artists: [n % artists], bassStart: 0.5, bassEnd: 0.5 }))
  const play = (songs: Candidate[], bpm: number, n: number, seed = 1) => {
    const played: number[] = [], r = random(seed)
    for (let i = 0; i < n; i++) played.push(pickSong(songs, bpm, played, r)!.id)
    return played
  }

  it('never repeats an artist within 10 songs', () => {
    const songs = library(16, 6, (a, i) => 100 + a * 4 + i)
    for (const seed of [1, 2, 3, 4, 5]) {
      const artists = play(songs, 128, 300, seed).map((id) => songs[id - 1].artists[0])
      artists.forEach((a, i) => assert.ok(!artists.slice(Math.max(0, i - ARTIST_GAP), i).includes(a), `artist ${a} came back too soon at ${i}`))
    }
  })
  it('shortens the gap to fit the number of artists', () => {
    for (const n of [1, 2, 5, 10, 11]) {
      const songs = library(n, 6, () => 128), gap = Math.min(ARTIST_GAP, n - 1)
      const artists = play(songs, 128, 100).map((id) => songs[id - 1].artists[0])
      artists.forEach((a, i) => assert.ok(!artists.slice(Math.max(0, i - gap), i).includes(a), `${n} artists: ${a} came back too soon at ${i}`))
    }
  })
  it('keeps going when one artist is on every song', () => {
    const songs = library(6, 3, () => 128).map((s) => ({ ...s, artists: [...s.artists, 99] }))
    assert.equal(new Set(play(songs, 128, 18)).size, 18)
  })
  it('stays within 4% when enough artists are there', () => {
    const songs = library(20, 5, (a) => (a < 12 ? 128 : 90))
    for (const id of play(songs, 128, 60)) assert.equal(songs[id - 1].bpm, 128)
  })
  it('widens to the nearest tempos only as far as needed', () => {
    const songs = library(60, 3, (a) => 100 + a)
    const played = play(songs, 100, 40).map((id) => songs[id - 1].bpm)
    assert.ok(Math.max(...played) > 112, 'stayed too narrow')
    assert.ok(Math.max(...played) <= 119 * Math.exp(0.08) + 0.01, 'went too far')
  })
  it('plays every song in range before repeating, when artists have equal shares', () => {
    const songs = library(12, 4, () => 128)
    const played = play(songs, 128, 30)
    assert.equal(new Set(played).size, 30)
  })
  it('gives different mixes at a tempo with few songs', () => {
    const songs = library(60, 4, (a) => 100 + a)
    const mixes = [1, 2, 3, 4, 5, 6].map((seed) => play(songs, 200, 15, seed * 7919))
    assert.equal(new Set(mixes.map((m) => m.join())).size, 6)
    assert.ok(new Set(mixes.flat()).size > 40)
  })
  it('repeats in a new order once everything has played', () => {
    const songs = library(33, 1, () => 128)
    const played = play(songs, 128, 99)
    assert.equal(new Set(played.slice(0, 33)).size, 33)
    assert.notDeepEqual(played.slice(33, 66), played.slice(0, 33))
  })
  it('counts every credited artist', () => {
    const songs: Candidate[] = [{ id: 1, bpm: 120, artists: [1, 2], bassStart: 0.5, bassEnd: 0.5 }, { id: 2, bpm: 120, artists: [2], bassStart: 0.5, bassEnd: 0.5 }, { id: 3, bpm: 60, artists: [3], bassStart: 0.5, bassEnd: 0.5 }]
    assert.equal(pickSong(songs, 120, [1])!.id, 3)
  })
})

describe('mix timing', () => {
  it('keeps volume steady through the fade', () => {
    const { fadeIn, fadeOut } = fadeCurves()
    fadeIn.forEach((g, i) => assert.ok(Math.abs(g * g + fadeOut[i] ** 2 - 1) < 1e-6))
  })
  it('plays exactly the fade beats, however big the tempo jump', () => {
    for (const [from, to] of [[120, 120], [120, 124], [90, 200], [200, 90]]) {
      const s = glideSeconds(8, from, to)
      assert.ok(Math.abs(glideBeats(s, s, from, to) - 8) < 1e-9)
    }
    assert.equal(glideSeconds(8, 120, 120), 4)
  })
})

describe('pitch slide', () => {
  const sr = 44100, bpm = 120
  const tone = Float32Array.from({ length: 6 * sr }, (_, i) => 0.5 * Math.sin((2 * Math.PI * 440 * i) / sr))
  const job = { sampleRate: sr, start: 0.5 * sr, framesPerBeat: sr / 2, bpm: [bpm, bpm] as [number, number], seconds: 4 }
  const pitch = (y: Float32Array, at: number) => {
    const from = Math.round(at * sr), n = Math.round(0.1 * sr)
    let first = -1, last = 0, count = -1
    for (let i = from; i < from + n; i++) if (y[i] < 0 && y[i + 1] >= 0) { last = i + y[i] / (y[i] - y[i + 1]); if (first < 0) first = last; count++ }
    return 12 * Math.log2((count * sr) / (last - first) / 440)
  }

  for (const semitones of [-5, 3, 6]) {
    it(`slides ${semitones} semitones, up to it and back from it`, () => {
      const r = 2 ** (semitones / 12)
      const [out] = morph({ ...job, channels: [tone], rate: [1, r] }), [back] = morph({ ...job, channels: [tone], rate: [1 / r, 1], backwards: true })
      for (const [y, offset] of [[out, 0], [back, -semitones]] as const) {
        for (const at of [0.1, 2, 3.8]) assert.ok(Math.abs(pitch(y, at) - (offset + (semitones * (at + 0.05)) / 4)) < 0.35, `${pitch(y, at)} at ${at}s`)
      }
    })
  }
  it('keeps every beat on the clock, even while the tempo changes', () => {
    const clicks = new Float32Array(6 * sr)
    for (let b = 0; b < 12; b++) for (let i = 0; i < 400; i++) clicks[Math.round(b * (sr / 2)) + i] = Math.exp(-i / 60) * Math.sin(i / 3)
    const seconds = glideSeconds(8, 120, 140)
    const [y] = morph({ ...job, channels: [clicks], bpm: [120, 140], seconds, rate: [1, 1.3] })
    for (let b = 1; b < 7; b++) {
      let t = 0
      while (glideBeats(t, seconds, 120, 140) < b) t += 0.0005
      let peak = 0, where = 0
      for (let i = Math.round((t - 0.1) * sr); i < (t + 0.1) * sr; i++) if (Math.abs(y[i]) > peak) { peak = Math.abs(y[i]); where = i / sr }
      assert.ok(Math.abs(where - t) < 0.013, `beat ${b} is ${((where - t) * 1000).toFixed(1)} ms off`)
    }
  })
  it('joins normal playback exactly', () => {
    const noise = Float32Array.from({ length: 6 * sr }, (_, i) => Math.sin(i * i * 0.00001))
    const [y] = morph({ ...job, channels: [noise], rate: [1, 1.2] }), [z] = morph({ ...job, channels: [noise], rate: [0.8, 1], backwards: true })
    for (let i = 0; i < 500; i++) {
      assert.ok(Math.abs(y[i] - noise[0.5 * sr + i]) < 0.001)
      assert.ok(Math.abs(z[4 * sr - 1 - i] - noise[4.5 * sr - 1 - i]) < 0.02)
    }
  })
  it('finds the shortest way between two keys', () => {
    const scale = (root: number) => { const n = Array.from({ length: 12 }, (_, i) => ([0, 2, 4, 5, 7, 9, 11].includes((i - root + 12) % 12) ? 1 : 0) - 7 / 12); const m = Math.hypot(...n); return n.map((v) => v / m) }
    assert.equal(Math.round(keyShift(scale(0), 1, scale(2), 1)), 2)
    assert.equal(Math.round(keyShift(scale(0), 1, scale(9), 1)), -3)
    assert.ok(Math.abs(keyShift(scale(0), 1, scale(0), 1)) < 1e-9)
    assert.ok(Math.abs(keyShift(scale(0), 1, scale(0), 2 ** (0.5 / 12)) - 0.5) < 1e-9)
  })
})

describe('visual fade', () => {
  it('follows the power of the audio fade', () => {
    const { fadeIn, fadeOut } = fadeCurves()
    fadeIn.forEach((v, i) => {
      assert.ok(Math.abs(incomingShare(i / 64) - v * v) < 1e-6)
      assert.ok(Math.abs(1 - incomingShare(i / 64) - fadeOut[i] ** 2) < 1e-6)
    })
  })
})

describe('song matching', () => {
  it('picks the song whose opening bass is closest to the last one\'s ending', () => {
    const songs = Array.from({ length: 11 }, (_, i) => ({ id: i + 1, bpm: 128, artists: [i + 1], bassStart: i / 10, bassEnd: 0.5 }))
    for (let i = 0; i < 20; i++) assert.equal(pickSong(songs, 128, [1])!.id, 6)
  })
})

describe('limiter', () => {
  it('holds a 24 dB boost under the ceiling and leaves quiet audio alone', () => {
    const run = (gain: number) => {
      const x = drums({ bpm: 128, seconds: 4 }).map((v) => v * gain), y = new Float32Array(x.length)
      const l = new Limiter(SR, 1)
      for (let i = 0; i < x.length; i += 128) l.process([x.subarray(i, i + 128)], [y.subarray(i, i + 128)])
      return { x, y, look: l.look as number }
    }
    assert.ok(run(16).y.every((v) => Math.abs(v) <= 0.945))
    const { x, y, look } = run(0.5)
    for (let i = look; i < y.length; i += 97) assert.ok(Math.abs(y[i] - x[i - look]) < 1e-4)
  })
})

describe('titles', () => {
  const cases: [string, string, string][] = [
    ['Blinding Lights', '', 'original'], ['Save Your Tears (Remix)', '', 'remix'], ['Be With Me 2009 (Slowed)', '', 'slowed'], ['So Much In Love - Sped Up', '', 'sped_up'],
    ['Passionate Highs (Fast)', '', 'sped_up'], ['Candy Shop (Extended Mix)', '', 'extended'], ['Moodwave (Radio Edit)', '', 'original'], ['Mindlock 909 (Original Mix)', '', 'original'],
    ['Que Pasa (Guaracha Mix)', '', 'remix'], ['Live Forever', '', 'original'], ['The Hills (Live)', '', 'live'], ['Starboy', 'Live At SoFi Stadium', 'live'],
    ['Come and See Me (feat. Drake)', '', 'original'], ['Alone', 'Alone (Slowed + Reverb)', 'slowed'], ['Runaway (Instrumental)', '', 'instrumental'], ['Song (feat. Live Wire)', '', 'original'],
  ]
  for (const [title, album, want] of cases) it(`"${title}"${album && ` on "${album}"`} is ${want}`, () => assert.equal(classify(title, album), want))
  it('treats reissues as the same song and remixes as different ones', () => {
    assert.equal(songKey('Moodwave (Radio Edit)'), songKey('Moodwave'))
    assert.equal(songKey('Recognize (feat. Drake)'), songKey('Recognize'))
    assert.notEqual(songKey('Moodwave (X Remix)'), songKey('Moodwave'))
  })
})

describe('database', () => {
  it('finds songs by BPM range and merges two profiles of one artist', () => {
    const db = createDb(':memory:')
    for (const [id, c] of [[1, 1], [2, 1], [3, 3]]) db.prepare('INSERT INTO artists VALUES (?, ?, ?)').run(id, 'a' + id, c)
    for (const [id, bpm, status, artist] of [[10, 119.9, 'ok', 1], [11, 125, 'ok', 2], [12, 125, 'poor_grid', 3], [13, 131, 'ok', 3]] as const) {
      db.prepare(`INSERT INTO songs (id, bpm, status, title, version_type, song_key, bass_start, bass_end) VALUES (?, ?, ?, 't', 'original', 't', 0.8, 0.6)`).run(id, bpm, status)
      db.prepare('INSERT INTO song_artists VALUES (?, ?, 0)').run(id, artist)
    }
    assert.deepEqual(songsInRange(db, 119, 130), [{ id: 10, bpm: 119.9, artists: [1], bassStart: 0.8, bassEnd: 0.6 }, { id: 11, bpm: 125, artists: [1], bassStart: 0.8, bassEnd: 0.6 }])
    const plan = db.prepare(`EXPLAIN QUERY PLAN SELECT id FROM songs WHERE status = 'ok' AND bpm BETWEEN 119 AND 130`).all() as { detail: string }[]
    assert.match(plan[0].detail, /songs_by_bpm/)
  })
})
