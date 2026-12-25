import { parseArgs } from 'node:util'

export type Kind = 'song' | 'artist' | 'album' | 'search'
export type Range = [number, number]
export type Level = keyof typeof LEVELS
export interface Options { kind: Kind; names: string[]; year?: Range; bpm?: Range; popularity?: Level[]; perArtist: number; limit: number }

/** Deezer's popularity score, 0 to about 1,000,000. */
export const LEVELS = { hits: [700_000, Infinity], known: [200_000, 700_000], underground: [0, 200_000] } as const
export const levelOf = (rank: number) => (Object.keys(LEVELS) as Level[]).find((l) => rank >= LEVELS[l][0])!
export const within = (v: number, r?: Range) => !r || (v >= r[0] && v <= r[1])

/** Shows the reason instead of a stack trace. */
export function orExit<T>(run: () => T): T {
  try { return run() } catch (e) { console.error(e instanceof Error ? e.message : e); process.exit(1) }
}

const FLAGS = ['artist', 'album', 'search', 'year', 'popularity', 'bpm', 'per-artist', 'limit']

export const usage = (command: 'add' | 'remove') => `Usage:
  npm run map:${command} -- "Title - Artist" ["Title - Artist" ...]
  npm run map:${command} -- --artist "Name" ["Name" ...]
  npm run map:${command} -- --album "Title - Artist" ["Title - Artist" ...]
  npm run map:${command} -- --search ${command === 'add' ? '"words"' : '["words"]'} [--year 2020-2024] [--popularity hits|known|underground] [--bpm 120-130]${command === 'add' ? ' [--per-artist 3] [--limit 50]' : ''}`

function range(flag: string, text: string): Range {
  const m = text.match(/^(\d+(?:\.\d+)?)?(-)?(\d+(?:\.\d+)?)?$/)
  if (!m || (!m[1] && !m[3])) throw new Error(`--${flag} needs a number or a range, such as 120-130, not "${text}".`)
  const half = flag === 'bpm' ? 0.5 : 0
  const r: Range = m[2] ? [Number(m[1] ?? 0), Number(m[3] ?? Infinity)] : [Number(text) - half, Number(text) + half]
  if (r[0] > r[1]) throw new Error(`--${flag} ${text} is backwards.`)
  return r
}

function count(flag: string, text: string) {
  if (!/^[1-9]\d*$/.test(text)) throw new Error(`--${flag} needs a whole number of 1 or more, not "${text}".`)
  return Number(text)
}

/** npm keeps flags for itself when the "--" before them is missing. */
export function checkDashes(script: string, flags = FLAGS, env: Record<string, string | undefined> = process.env) {
  const lost = flags.find((f) => env[`npm_config_${f.replace('-', '_')}`] !== undefined)
  if (lost) throw new Error(`Put "--" before the flags: npm run ${script} -- --${lost} ...`)
}

export function readOptions(command: 'add' | 'remove', argv: string[]): Options {
  const text = { type: 'string' } as const, flag = { type: 'boolean' } as const
  const { values: v, positionals } = parseArgs({
    args: argv, allowPositionals: true,
    options: { artist: flag, album: flag, search: flag, year: text, popularity: text, bpm: text, 'per-artist': text, limit: text },
  })
  const kinds = (['artist', 'album', 'search'] as const).filter((k) => v[k])
  if (kinds.length > 1) throw new Error(`Use one of ${kinds.map((k) => '--' + k).join(' and ')} at a time.`)
  const kind: Kind = kinds[0] ?? 'song', names = positionals.map((n) => n.trim()).filter(Boolean)
  const filter = (['year', 'popularity', 'bpm', 'per-artist', 'limit'] as const).find((f) => v[f] !== undefined)
  if (filter && kind !== 'search') throw new Error(`--${filter} only works with --search.`)
  if (command === 'remove' && (v['per-artist'] ?? v.limit) !== undefined) throw new Error('--per-artist and --limit only work with map:add.')
  if (!names.length && !(command === 'remove' && kind === 'search' && filter)) throw new Error(usage(command))
  const popularity = v.popularity?.split(',').map((l) => l.trim().toLowerCase())
  if (popularity?.some((l) => !(l in LEVELS))) throw new Error(`--popularity is one of ${Object.keys(LEVELS).join(', ')}.`)
  return {
    kind, names, popularity: popularity as Level[] | undefined, year: v.year === undefined ? undefined : range('year', v.year), bpm: v.bpm === undefined ? undefined : range('bpm', v.bpm),
    perArtist: count('per-artist', v['per-artist'] ?? '3'), limit: count('limit', v.limit ?? '50'),
  }
}
