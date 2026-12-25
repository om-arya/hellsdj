import { morph, type MorphJob } from './morph.ts'

self.onmessage = (e: MessageEvent<{ id: number; jobs: MorphJob[] }>) => {
  const songs = e.data.jobs.map(morph)
  self.postMessage({ id: e.data.id, songs }, { transfer: songs.flat().map((c) => c.buffer) })
}
