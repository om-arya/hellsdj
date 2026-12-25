import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { analyze, scoreBars } from '../lib/analysis.ts'
import { drums, rollingDrums, SR } from './drums.ts'

const run = (o: Parameters<typeof drums>[0]) => analyze(drums(o), SR)

describe('tempo and beat grid', { concurrency: true }, () => {
  for (const bpm of [90, 100, 113.3, 128, 140, 150]) {
    it(`finds ${bpm} BPM and the bar line`, () => {
      const a = run({ bpm, offset: 0.3 })
      assert.equal(a.reject, null)
      assert.ok(Math.abs(a.metrics.bpm / bpm - 1) < 0.0005, `got ${a.metrics.bpm}`)
      const bar = 240 / bpm, off = (((a.firstBar - 0.3) % bar) + bar) % bar
      assert.ok(Math.min(off, bar - off) < 0.012, `bar line is off by ${Math.min(off, bar - off)}s`)
    })
  }
  for (const bpm of [180, 190]) {
    it(`does not mistake ${bpm} BPM for two-thirds of it`, () => {
      const found = analyze(rollingDrums(bpm), SR)
      assert.ok(Math.abs(found.metrics.bpm - bpm) < 0.5, `found ${found.metrics.bpm}`)
      assert.equal(found.reject, null)
    })
  }
  it('refuses songs where half the tempo fits about as well', () => assert.equal(run({ bpm: 174 }).reject, 'half_or_double_tempo'))
  it('trusts a tempo it is given', () => {
    const found = analyze(drums({ bpm: 174 }), SR, 174)
    assert.ok(Math.abs(found.metrics.bpm - 174) < 0.1, `found ${found.metrics.bpm}`)
    assert.equal(found.reject, null)
  })
  it('refuses 3 beats to a bar', () => assert.equal(run({ bpm: 120, beatsPerBar: 3, fourOnFloor: false }).reject, 'not_4_4'))
  it('refuses a tempo that drifts', () => assert.equal(run({ bpm: 120, drift: 0.04 }).reject, 'tempo_drift'))
  it('refuses silence and noise without a beat', () => {
    assert.equal(analyze(new Float32Array(SR * 30), SR).reject, 'silent')
    let seed = 3
    const noise = Float32Array.from({ length: SR * 30 }, () => (((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x3fffffff) - 1) * 0.3)
    assert.ok(analyze(noise, SR).reject)
  })
  it('gives the same result every time', () => {
    const x = drums({ bpm: 124 })
    assert.deepEqual(analyze(x, SR), analyze(x, SR))
  })
})

describe('clip length and start', () => {
  it('uses 12 bars, or 8 when 12 do not fit', () => {
    assert.equal(run({ bpm: 140 }).bars, 12)
    assert.equal(run({ bpm: 113.3 }).bars, 12)
    assert.equal(run({ bpm: 90 }).bars, 8)
  })
  it('always leaves room for the whole clip', () => {
    for (const bpm of [90, 128, 150]) {
      const a = run({ bpm })
      assert.ok(a.start >= 0 && a.start + (a.bars * 240) / a.metrics.bpm <= 29.98)
    }
  })
  it('starts where the energy rises', () => {
    const drop = 0.2 + (2 * 240) / 120
    const a = run({ bpm: 120, offset: 0.2, quietUntil: drop })
    assert.ok(Math.abs(a.start - drop) < 0.02, `started at ${a.start}, drop is at ${drop}`)
  })
  it('breaks ties with the earliest bar', () => {
    const { best, rows } = scoreBars([1, 3, 5], 4, 2, () => ({ loud: -10, bass: -12 }))
    assert.equal(best, 0)
    assert.equal(rows.length, 3)
  })
})
