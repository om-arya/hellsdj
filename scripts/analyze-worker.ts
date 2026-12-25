import { parentPort } from 'node:worker_threads'
import { MPEGDecoder } from 'mpg123-decoder'
import sharp from 'sharp'
import { analyze } from '../lib/analysis.ts'

const decoder = new MPEGDecoder({ enableGapless: true })
await decoder.ready

/** Up to three distinct colors, strongest first; vivid colors count for more than grey ones. */
async function coverColors(image: Uint8Array) {
  const { data, info } = await sharp(image).removeAlpha().toColourspace('srgb').resize(32, 32, { fit: 'fill' }).raw().toBuffer({ resolveWithObject: true })
  const bins = new Map<number, { n: number; w: number; c: [number, number, number] }>()
  for (let i = 0; i < data.length; i += info.channels) {
    const [r, g, b] = info.channels >= 3 ? [data[i], data[i + 1], data[i + 2]] : [data[i], data[i], data[i]]
    const hi = Math.max(r, g, b), lo = Math.min(r, g, b)
    const key = ((r >> 5) << 6) | ((g >> 5) << 3) | (b >> 5)
    const e = bins.get(key) ?? { n: 0, w: 0, c: [0, 0, 0] as [number, number, number] }
    e.n++; e.w += 0.15 + ((hi - lo) / 255) * (0.3 + hi / 255)
    e.c[0] += r; e.c[1] += g; e.c[2] += b
    bins.set(key, e)
  }
  const ranked = [...bins.values()].sort((a, b) => b.w - a.w).map((e) => e.c.map((v) => Math.round(v / e.n)))
  const picked: number[][] = []
  for (const c of ranked) {
    if (picked.every((p) => Math.hypot(p[0] - c[0], p[1] - c[1], p[2] - c[2]) > 70)) picked.push(c)
    if (picked.length === 3) break
  }
  return picked.map((c) => '#' + c.map((v) => v.toString(16).padStart(2, '0')).join(''))
}

parentPort!.on('message', async ({ audio, cover, bpm }: { audio: Uint8Array; cover: Uint8Array | null; bpm?: number }) => {
  try {
    await decoder.reset()
    const { channelData, samplesDecoded, sampleRate } = decoder.decode(audio)
    if (!samplesDecoded) throw new Error('preview could not be decoded')
    const [l, r = l] = channelData
    const mono = new Float32Array(samplesDecoded)
    for (let i = 0; i < samplesDecoded; i++) mono[i] = (l[i] + r[i]) / 2
    const colors = cover ? await coverColors(cover).catch(() => []) : []
    parentPort!.postMessage({ analysis: analyze(mono, sampleRate, bpm), colors })
  } catch (e) {
    parentPort!.postMessage({ error: String(e) })
  }
})
