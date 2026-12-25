import { deezer, type DeezerAlbum, type DeezerArtist, type DeezerTrack } from '../lib/deezer.ts'
import { plain, readName, titleKey } from '../lib/names.ts'
import { choose } from './ask.ts'

export type Wanted = { name: string; ids: number[] }

const OPTIONS = 10
const search = async <T>(what: string, q: string) => (await deezer<{ data: T[] }>(`/search/${what}?limit=100&q=${encodeURIComponent(q)}`)).data
const number = (n?: number) => (n ?? 0).toLocaleString('en-US')

/** One entry per different thing, each the best of its copies. */
function distinct<T>(items: T[], key: (t: T) => string, better: (a: T, b: T) => number) {
  const groups = new Map<string, T>()
  for (const t of items) { const k = key(t), had = groups.get(k); if (!had || better(t, had) < 0) groups.set(k, t) }
  return [...groups.values()]
}

const explicitFirst = (a: { explicit_lyrics?: boolean }, b: { explicit_lyrics?: boolean }) => Number(b.explicit_lyrics ?? false) - Number(a.explicit_lyrics ?? false)
export const trackKey = (t: DeezerTrack) => `${t.artist.id}:${titleKey(t.title, t.album.title)}`
const betterTrack = (a: DeezerTrack, b: DeezerTrack) => Number(!!b.preview) - Number(!!a.preview) || explicitFirst(a, b) || b.rank - a.rank

export async function findSong(text: string): Promise<DeezerTrack | null> {
  const names = readName(text)
  const found = await search<DeezerTrack>('track', [names[0].title, names[0].artist].filter(Boolean).join(' '))
  for (const { title, artist } of names) {
    const exact = distinct(found.filter((t) => titleKey(t.title, t.album.title) === titleKey(title) && (!artist || plain(t.artist.name) === plain(artist))), trackKey, betterTrack)
    if (exact.length === 1 && (artist || names.length === 1)) return exact[0]
    if (exact.length) return pick(exact)
  }
  return found.length ? pick(distinct(found, trackKey, betterTrack)) : null

  async function pick(options: DeezerTrack[]) {
    return (await choose(`"${text}" could be:`, options.slice(0, OPTIONS), (t) => `${t.title} - ${t.artist.name} (${t.album.title})`))[0] ?? null
  }
}

/** The explicit copy of a track that is marked as clean or unknown. */
export async function explicitCopy(t: DeezerTrack): Promise<DeezerTrack | null> {
  if (t.explicit_lyrics || !t.explicit_content_lyrics) return null
  const copies = (await search<DeezerTrack>('track', `${t.title_short} ${t.artist.name}`)).filter((c) => c.explicit_lyrics && c.preview && trackKey(c) === trackKey(t))
  return copies.sort(betterTrack)[0] ?? null
}

type FoundAlbum = DeezerAlbum & { artist: DeezerArtist; nb_tracks: number; explicit_lyrics?: boolean }

export async function findAlbum(text: string): Promise<FoundAlbum | null> {
  const names = readName(text)
  const found = await search<FoundAlbum>('album', [names[0].title, names[0].artist].filter(Boolean).join(' '))
  const isAlbum = (a: FoundAlbum) => Number(a.record_type === 'album')
  const better = (a: FoundAlbum, b: FoundAlbum) => isAlbum(b) - isAlbum(a) || explicitFirst(a, b) || b.nb_tracks - a.nb_tracks
  const key = (a: FoundAlbum) => `${a.artist.id}:${titleKey(a.title)}`
  const pick = async (options: FoundAlbum[]) =>
    (await choose(`"${text}" could be:`, options.slice(0, OPTIONS), (a) => `${a.title} - ${a.artist.name} (${a.record_type}, ${a.nb_tracks} song${a.nb_tracks === 1 ? '' : 's'})`))[0] ?? null
  for (const { title, artist } of names) {
    const exact = distinct(found.filter((a) => titleKey(a.title) === titleKey(title) && (!artist || plain(a.artist.name) === plain(artist))), key, better)
    if (exact.length === 1 && (artist || names.length === 1)) return exact[0]
    if (exact.length) return pick(exact)
  }
  return found.length ? pick(distinct(found, key, better)) : null
}

export async function findArtist(text: string): Promise<Wanted | null> {
  if (/^\d+(\+\d+)*$/.test(text)) {
    const ids = text.split('+').map(Number)
    return { name: (await deezer<DeezerArtist>(`/artist/${ids[0]}`)).name, ids }
  }
  const found = await search<DeezerArtist>('artist', text)
  const exact = found.filter((a) => plain(a.name) === plain(text)).sort((a, b) => (b.nb_fan ?? 0) - (a.nb_fan ?? 0))
  const serious = exact.filter((a) => (a.nb_fan ?? 0) * 20 > (exact[0].nb_fan ?? 0) && (a.nb_album ?? 0) > 0)
  const clear = serious.length === 1 ? serious[0] : exact.length === 1 ? exact[0] : null
  if (clear) return { name: clear.name, ids: [clear.id] }
  if (!found.length) return null
  const picks = await choose(`"${text}" could be:`, (serious.length ? serious : found).slice(0, OPTIONS), (a) => `${a.name}: ${number(a.nb_fan)} fans, ${number(a.nb_album)} releases (ID ${a.id})`, true)
  return picks.length ? { name: picks[0].name, ids: picks.map((a) => a.id) } : null
}
