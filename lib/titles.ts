/** Works out which version of a song a title describes. Only originals and remixes go into rotation. */
export type VersionType = 'original' | 'remix' | 'extended' | 'slowed' | 'sped_up' | 'live' | 'instrumental' | 'acoustic' | 'dj_mix'

export const PLAYABLE: ReadonlySet<VersionType> = new Set(['original', 'remix'])

const RULES: [VersionType, RegExp][] = [
  ['slowed', /\b(slowed|slow version|chopped|screwed)\b/],
  ['sped_up', /\b(sped[ -]?up|speed(ed)?[ -]?up|nightcore|fast(er)?)\b/],
  ['extended', /\bextended\b/],
  ['live', /\blive\b/],
  ['instrumental', /\b(instrumentals?|karaoke|a ?cappella|acapella)\b/],
  ['acoustic', /\b(acoustic|unplugged|piano version|stripped)\b/],
  ['dj_mix', /\bmixed\b/],
  ['remix', /\b(remix(ed)?|rmx|re-?work|re-?fix|bootleg|flip|vip|dub|re-?edit)\b/],
]
/** Labels that name the ordinary release, so they don't make a different song. */
const ORDINARY = /^(original( mix| version)?|radio (edit|mix|version)|album version|single version|main version|explicit( version)?|clean( version)?|bonus track|(\d{4} )?remaster(ed)?( \d{4})?|from .*|feat\.? .*|ft\.? .*|with .*)$/
const NAMED_MIX = /\b(mix|edit|version)$/

const lower = (s: string) => s.toLowerCase().normalize('NFKC').replace(/[’‘]/g, "'")

/** Text in brackets, or after a spaced dash: the parts of a title that describe a version. */
function labels(title: string) {
  const out = [...title.matchAll(/[([]([^)\]]*)[)\]]/g)].map((m) => m[1])
  const plain = title.replace(/[([][^)\]]*[)\]]/g, ' ').trim()
  const dash = plain.split(/\s[-–—]\s/)
  return { labels: [...out, ...dash.slice(1)].map((s) => lower(s).trim()).filter(Boolean), base: lower(dash[0]).trim() }
}

export function classify(title: string, album = ''): VersionType {
  const { labels: parts } = labels(title)
  for (const [type, rule] of RULES) if (parts.some((p) => rule.test(p) && !/^(feat|ft|with|from)\b/.test(p))) return type
  const release = labels(album).labels
  for (const type of ['slowed', 'sped_up', 'instrumental', 'acoustic', 'dj_mix'] as const) {
    if (release.some((p) => RULES.find(([t]) => t === type)![1].test(p))) return type
  }
  if (/\blive (at|from|in)\b/.test(lower(album))) return 'live'
  return parts.some((p) => !ORDINARY.test(p) && NAMED_MIX.test(p)) ? 'remix' : 'original'
}

/** Same key means the same recording under a different release. */
export function songKey(title: string) {
  const { labels: parts, base } = labels(title)
  const kept = parts.filter((p) => !ORDINARY.test(p)).sort()
  const clean = (s: string) => s.replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
  return [clean(base) || base, ...kept.map(clean)].join('|')
}
