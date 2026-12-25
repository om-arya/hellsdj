/** In-place radix-2 FFT with precomputed tables. */
export class FFT {
  readonly size: number
  private cos: Float64Array
  private sin: Float64Array
  private rev: Uint32Array

  constructor(size: number) {
    this.size = size
    this.cos = new Float64Array(size / 2)
    this.sin = new Float64Array(size / 2)
    for (let i = 0; i < size / 2; i++) {
      this.cos[i] = Math.cos((2 * Math.PI * i) / size)
      this.sin[i] = -Math.sin((2 * Math.PI * i) / size)
    }
    const bits = Math.log2(size)
    this.rev = new Uint32Array(size)
    for (let i = 0; i < size; i++) {
      let r = 0
      for (let b = 0; b < bits; b++) if (i & (1 << b)) r |= 1 << (bits - 1 - b)
      this.rev[i] = r
    }
  }

  transform(re: Float64Array, im: Float64Array) {
    const n = this.size
    for (let i = 0; i < n; i++) {
      const j = this.rev[i]
      if (j > i) {
        const a = re[i]; re[i] = re[j]; re[j] = a
        const b = im[i]; im[i] = im[j]; im[j] = b
      }
    }
    for (let len = 2; len <= n; len <<= 1) {
      const half = len >> 1
      const step = n / len
      for (let i = 0; i < n; i += len) {
        for (let k = 0, t = 0; k < half; k++, t += step) {
          const c = this.cos[t], s = this.sin[t]
          const xr = re[i + k + half], xi = im[i + k + half]
          const yr = xr * c - xi * s, yi = xr * s + xi * c
          re[i + k + half] = re[i + k] - yr
          im[i + k + half] = im[i + k] - yi
          re[i + k] += yr
          im[i + k] += yi
        }
      }
    }
  }
}
