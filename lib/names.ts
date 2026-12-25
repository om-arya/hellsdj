import { classify, songKey } from './titles.ts'

export const plain = (s: string) => {
  const t = s.toLowerCase().normalize('NFKD').replace(/\p{M}/gu, '').replace(/ø/g, 'o')
  return t.replace(/[^\p{L}\p{N}]/gu, '') || t.trim()
}

/** Matches titles that name the same version of the same song. */
export const titleKey = (title: string, album = '') => [classify(title, album), ...songKey(title).split('|').map(plain)].join('|')

export interface Name { title: string; artist: string | null }

/** Ways to read "Title - Artist", likeliest first. Titles can contain dashes too. */
export function readName(text: string): Name[] {
  const whole = { title: text.trim(), artist: null }
  const cut = [...text.matchAll(/\s[-–—]\s/g)].at(-1)
  return cut ? [{ title: text.slice(0, cut.index).trim(), artist: text.slice(cut.index + cut[0].length).trim() }, whole] : [whole]
}
