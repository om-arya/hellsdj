/** Removes songs from the database: npm run map:remove (run it bare to see how) */
import { openDb } from '../lib/db.ts'
import { by, credits, readLibrary, removeEntries, sameTitle, withCopies, type Entry } from '../lib/library.ts'
import { plain, readName, titleKey } from '../lib/names.ts'
import { checkDashes, levelOf, readOptions, within, type Options } from './args.ts'
import { choose, confirm } from './ask.ts'

const OPTIONS = 10
function groupBy<T>(items: T[], key: (t: T) => string | number): T[][] {
  const groups = new Map<string | number, T[]>()
  for (const t of items) groups.set(key(t), [...(groups.get(key(t)) ?? []), t])
  return [...groups.values()]
}
const has = (text: string, words: string) => words.split(/\s+/).every((w) => plain(text).includes(plain(w)))

async function findSong(all: Entry[], text: string): Promise<Entry[]> {
  const playable = all.filter((e) => e.status === 'ok'), names = readName(text)
  const line = (e: Entry) => `${e.title} - ${by(e)} (${e.album})`
  for (const { title, artist } of names) {
    const exact = playable.filter((e) => sameTitle(e, title) && (!artist || credits(e, artist)))
    if (exact.length === 1) return exact
    if (exact.length) return choose(`"${text}" could be:`, exact.slice(0, OPTIONS), line)
  }
  const near = playable.filter((e) => has(e.title, names[0].title) && (!names[0].artist || has(by(e), names[0].artist)))
  return near.length ? choose(`"${text}" could be:`, near.slice(0, OPTIONS), line) : []
}

async function findArtist(all: Entry[], text: string): Promise<Entry[]> {
  const artists = [...new Map(all.flatMap((e) => e.artists).map((a) => [a.id, a])).values()]
  const ids = /^\d+(\+\d+)*$/.test(text) ? text.split('+').map(Number) : null
  const songs = (canonical: number) => all.filter((e) => e.artists.some((a) => a.canonical === canonical))
  const matching = (test: (name: string) => boolean) => groupBy(artists.filter((a) => ids ? ids.includes(a.id) : test(a.name)), (a) => a.canonical).map((g) => g[0])
  const exact = matching((n) => plain(n) === plain(text)), found = exact.length ? exact : matching((n) => has(n, text))
  if (ids || (exact.length === 1)) return exact.flatMap((a) => songs(a.canonical))
  if (!found.length) return []
  const picked = await choose(`"${text}" could be:`, found.slice(0, OPTIONS), (a) => `${a.name}: ${songs(a.canonical).filter((e) => e.status === 'ok').length} playable songs (ID ${a.id})`)
  return picked.flatMap((a) => songs(a.canonical))
}

async function findAlbum(all: Entry[], text: string): Promise<Entry[]> {
  const names = readName(text)
  const albums = (test: (e: Entry) => boolean) => {
    const ids = new Set(all.filter((e) => e.album && test(e)).map((e) => e.album_id))
    const releases = groupBy(all.filter((e) => ids.has(e.album_id)), (e) => e.album_id)
    const main = (songs: Entry[]) => groupBy(songs.flatMap((e) => e.artists.slice(0, 1)), (a) => a.canonical).sort((a, b) => b.length - a.length)[0]?.[0]
    return groupBy(releases.map((songs) => ({ songs, main: main(songs) })), (r) => `${r.main?.canonical}:${titleKey(r.songs[0].album)}`)
      .map((g) => ({ title: g[0].songs[0].album, artist: g[0].main?.name ?? '', songs: g.flatMap((r) => r.songs) }))
  }
  const ask = async (found: ReturnType<typeof albums>) => (await choose(`"${text}" could be:`, found.slice(0, OPTIONS), (a) => `${a.title} - ${a.artist}`)).flatMap((a) => a.songs)
  for (const { title, artist } of names) {
    const exact = albums((e) => titleKey(e.album) === titleKey(title) && (!artist || credits(e, artist)))
    if (exact.length === 1) return exact[0].songs
    if (exact.length) return ask(exact)
  }
  const near = albums((e) => has(e.album, names[0].title) && (!names[0].artist || has(by(e), names[0].artist)))
  return near.length ? ask(near) : []
}

const findMatches = (all: Entry[], { names, year, popularity, bpm }: Options) => all.filter((e) => e.status === 'ok'
  && (!names.length || names.some((n) => has(`${e.title} ${by(e)} ${e.album}`, n)))
  && (!year || within(Number(e.release_date?.slice(0, 4)) || -1, year)) && within(e.bpm!, bpm) && (!popularity || popularity.includes(levelOf(e.rank))))

try {
  checkDashes('map:remove')
  const options = readOptions('remove', process.argv.slice(2))
  const db = openDb(), all = readLibrary(db), chosen: Entry[] = []
  if (options.kind === 'search') chosen.push(...findMatches(all, options))
  else {
    const find = { song: findSong, artist: findArtist, album: findAlbum }[options.kind]
    for (const name of options.names) {
      const found = await find(all, name)
      if (!found.length) { console.log(`Nothing to remove for "${name}".`); process.exitCode = 1 }
      chosen.push(...found)
    }
  }
  const entries = withCopies(all, chosen), songs = entries.filter((e) => e.status === 'ok'), hidden = entries.length - songs.length
  if (!entries.length) { if (options.kind === 'search') console.log('No songs match.') }
  else {
    console.log()
    for (const e of songs) console.log(`  ${e.bpm!.toFixed(0).padStart(3)} BPM  ${e.release_date?.slice(0, 4) ?? '    '}  ${levelOf(e.rank).padEnd(11)}  ${e.title} - ${by(e)}`)
    if (songs.length) console.log()
    const what = `${songs.length} playable song${songs.length === 1 ? '' : 's'}`
    if (await confirm(`Remove ${what}${hidden ? ` and ${hidden} left-out entr${hidden === 1 ? 'y' : 'ies'}` : ''}?`)) { removeEntries(db, entries); console.log(`Removed ${what}.`) }
    else console.log('Nothing was removed.')
  }
  db.close()
} catch (e) {
  console.error(e instanceof Error ? e.message : e)
  process.exitCode = 1
}
