/** Look-ahead peak limiter: lets the EQ boost hard while keeping the output below the ceiling. */
export class Limiter {
  constructor(sampleRate, channels = 2, ceiling = 0.94) {
    this.ceiling = ceiling
    this.look = Math.round(0.004 * sampleRate)
    this.release = Math.exp(-1 / (0.12 * sampleRate))
    this.delay = Array.from({ length: channels }, () => new Float32Array(this.look))
    this.needed = new Float32Array(this.look).fill(1)
    this.at = 0
    this.held = 1
    this.smooth = new Float32Array(this.look).fill(1)
    this.sum = this.look
    this.reduction = 1
  }
  process(input, output) {
    const n = output[0].length
    for (let i = 0; i < n; i++) {
      let peak = 0
      for (let c = 0; c < output.length; c++) peak = Math.max(peak, Math.abs(input[c] ? input[c][i] : input[0] ? input[0][i] : 0))
      const p = this.at
      this.needed[p] = peak > this.ceiling ? this.ceiling / peak : 1
      // Lowest gain needed by anything still in the delay line, recovering slowly.
      let low = 1
      if (this.needed[p] <= this.held) low = this.needed[p]
      else for (let k = 0; k < this.look; k++) if (this.needed[k] < low) low = this.needed[k]
      this.held = low < this.held ? low : Math.min(low, 1 - (1 - this.held) * this.release)
      // A moving average over the look-ahead turns the step into a ramp that lands before the peak does.
      this.sum += this.held - this.smooth[p]
      this.smooth[p] = this.held
      const gain = this.sum / this.look
      for (let c = 0; c < output.length; c++) {
        const line = this.delay[c] ?? this.delay[0]
        const x = input[c] ? input[c][i] : input[0] ? input[0][i] : 0
        output[c][i] = Math.max(-1, Math.min(1, line[p] * gain))
        line[p] = x
      }
      this.reduction = gain
      this.at = p + 1 === this.look ? 0 : p + 1
    }
  }
}

if (typeof AudioWorkletProcessor !== 'undefined') {
  registerProcessor('limiter', class extends AudioWorkletProcessor {
    constructor() { super(); this.limiter = new Limiter(sampleRate) }
    process([input], [output]) { this.limiter.process(input, output); return true }
  })
}
