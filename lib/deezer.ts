/** Small Deezer client that stays under the public limit of 50 requests per 5 seconds. */
const API = 'https://api.deezer.com'
const LIMIT = 45
const WINDOW_MS = 5000
const sent: number[] = []
let gate: Promise<void> = Promise.resolve()

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

function takeSlot() {
  gate = gate.then(async () => {
    while (sent.length >= LIMIT) {
      const wait = sent[0] + WINDOW_MS - Date.now()
      if (wait > 0) await sleep(wait)
      while (sent.length && sent[0] + WINDOW_MS <= Date.now()) sent.shift()
    }
    sent.push(Date.now())
  })
  return gate
}

export class DeezerError extends Error {
  code: number
  constructor(message: string, code: number) { super(message); this.code = code }
}

const QUOTA = 4
const BUSY = 700

export async function deezer<T>(path: string, tries = 5): Promise<T> {
  for (let i = 1; ; i++) {
    await takeSlot()
    try {
      const res = await fetch(path.startsWith('http') ? path : API + path, { signal: AbortSignal.timeout(15000), cache: 'no-store' })
      if (!res.ok) throw new DeezerError(`Deezer answered ${res.status}`, res.status >= 500 ? BUSY : res.status)
      const body = await res.json()
      if (body?.error) throw new DeezerError(body.error.message ?? 'Deezer error', body.error.code ?? 0)
      return body as T
    } catch (e) {
      const permanent = e instanceof DeezerError && e.code !== QUOTA && e.code !== BUSY
      if (permanent || i >= tries) throw e
      await sleep(e instanceof DeezerError && e.code === QUOTA ? WINDOW_MS : 400 * 2 ** i)
    }
  }
}

export async function deezerAll<T>(path: string): Promise<T[]> {
  const out: T[] = []
  let next: string | undefined = `${path}${path.includes('?') ? '&' : '?'}limit=100`
  while (next) {
    const page: { data: T[]; next?: string } = await deezer(next)
    out.push(...page.data)
    next = page.next?.replace(/^http:/, 'https:')
  }
  return out
}

export interface DeezerArtist { id: number; name: string; nb_fan?: number; nb_album?: number }
export interface DeezerAlbum { id: number; title: string; cover_medium?: string; cover_big?: string; cover_xl?: string; release_date?: string; record_type?: string }
export interface DeezerPlaylist { id: number; title: string; nb_tracks: number }
export interface DeezerTrack {
  id: number; title: string; title_short: string; title_version?: string; isrc: string; duration: number; rank: number
  preview: string; bpm?: number; release_date?: string; explicit_lyrics?: boolean
  /** 0 is not explicit, 1 explicit, 3 a clean edit; others are unknown. */
  explicit_content_lyrics?: number
  artist: DeezerArtist; contributors?: DeezerArtist[]; album: DeezerAlbum
}

/** The part of a preview link that names the audio file, without the expiring signature. */
export const previewKey = (url: string) => url.split('?')[0].split('/').pop()!.replace('.mp3', '')

/** Downloads pause together when the file server asks for fewer requests. */
let quietUntil = 0

export async function download(url: string, tries = 7): Promise<Uint8Array> {
  for (let i = 1; ; i++) {
    try {
      while (quietUntil > Date.now()) await sleep(quietUntil - Date.now() + Math.random() * 500)
      const res = await fetch(url, { signal: AbortSignal.timeout(20000) })
      if (res.status === 429) quietUntil = Date.now() + 1000 * (Number(res.headers.get('retry-after')) || 5)
      if (!res.ok) throw new Error(`download answered ${res.status}`)
      return new Uint8Array(await res.arrayBuffer())
    } catch (e) {
      if (i >= tries) throw e
      await sleep(Math.min(4000, 400 * 2 ** i))
    }
  }
}
