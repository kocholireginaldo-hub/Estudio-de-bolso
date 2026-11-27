// DSP puro (sem Web Audio): usado na interface, no Worker e nos testes em Node.

export const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
export const dbToGain = (db) => Math.pow(10, db / 20);
export const gainToDb = (g) => (g > 1e-9 ? 20 * Math.log10(g) : -180);

/* ---------- FFT radix-2 in-place ---------- */
const twiddles = new Map();
export function fft(re, im, inverse = false) {
  const n = re.length;
  let t = twiddles.get(n);
  if (!t) {
    t = { cos: new Float64Array(n / 2), sin: new Float64Array(n / 2) };
    for (let i = 0; i < n / 2; i++) { t.cos[i] = Math.cos((2 * Math.PI * i) / n); t.sin[i] = Math.sin((2 * Math.PI * i) / n); }
    twiddles.set(n, t);
  }
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { let x = re[i]; re[i] = re[j]; re[j] = x; x = im[i]; im[i] = im[j]; im[j] = x; }
  }
  const sign = inverse ? 1 : -1;
  for (let len = 2; len <= n; len <<= 1) {
    const half = len >> 1, step = n / len;
    for (let i = 0; i < n; i += len) {
      for (let k = 0; k < half; k++) {
        const wr = t.cos[k * step], wi = sign * t.sin[k * step];
        const a = i + k, b = a + half;
        const xr = re[b] * wr - im[b] * wi, xi = re[b] * wi + im[b] * wr;
        re[b] = re[a] - xr; im[b] = im[a] - xi; re[a] += xr; im[a] += xi;
      }
    }
  }
  if (inverse) for (let i = 0; i < n; i++) { re[i] /= n; im[i] /= n; }
}

export const hann = (n) => Float64Array.from({ length: n }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n));

/* ---------- Biquad (RBJ) para análise ---------- */
function biquadRun(x, b0, b1, b2, a1, a2) {
  const y = new Float32Array(x.length);
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < x.length; i++) {
    const v = b0 * x[i] + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
    x2 = x1; x1 = x[i]; y2 = y1; y1 = v; y[i] = v;
  }
  return y;
}

/** Filtro K (ITU-R BS.1770) calculado para qualquer taxa de amostragem. */
export function kWeight(x, sr) {
  let f0 = 1681.974450955533, G = 3.999843853973347, Q = 0.7071752369554196;
  let K = Math.tan((Math.PI * f0) / sr);
  const Vh = Math.pow(10, G / 20), Vb = Math.pow(Vh, 0.4996667741545416);
  let a0 = 1 + K / Q + K * K;
  const s1 = biquadRun(x, (Vh + (Vb * K) / Q + K * K) / a0, (2 * (K * K - Vh)) / a0, (Vh - (Vb * K) / Q + K * K) / a0,
    (2 * (K * K - 1)) / a0, (1 - K / Q + K * K) / a0);
  f0 = 38.13547087602444; Q = 0.5003270373238773; K = Math.tan((Math.PI * f0) / sr);
  a0 = 1 + K / Q + K * K;
  return biquadRun(s1, 1, -2, 1, (2 * (K * K - 1)) / a0, (1 - K / Q + K * K) / a0);
}

/** Loudness integrado (LUFS) com gating absoluto e relativo. channels: Float32Array[] */
export function loudness(channels, sr) {
  const n = channels[0].length;
  const block = Math.round(sr * 0.4), hop = Math.round(sr * 0.1);
  const weighted = channels.map((c) => kWeight(c, sr));
  const powers = [];
  const measure = (start, len) => {
    let sum = 0;
    for (const w of weighted) { let s = 0; for (let i = start; i < start + len; i++) s += w[i] * w[i]; sum += s / len; }
    return sum;
  };
  if (n < block) { if (n) powers.push(measure(0, n)); }
  else for (let s = 0; s + block <= n; s += hop) powers.push(measure(s, block));
  const L = (p) => -0.691 + 10 * Math.log10(p);
  const abs = powers.filter((p) => p > 0 && L(p) > -70);
  if (!abs.length) return { integrated: -Infinity, momentaryMax: -Infinity, range: 0 };
  const mean = (a) => a.reduce((s, v) => s + v, 0) / a.length;
  const rel = L(mean(abs)) - 10;
  const gated = abs.filter((p) => L(p) > rel);
  const sorted = gated.map(L).sort((a, b) => a - b);
  const q = (f) => sorted[Math.min(sorted.length - 1, Math.floor(f * sorted.length))];
  return { integrated: L(mean(gated)), momentaryMax: L(Math.max(...abs)), range: q(0.95) - q(0.1) };
}

/** Pico inter-amostral estimado (sobreamostragem 4x, sinc janelado). */
export function truePeak(channels) {
  const taps = 12;
  const phases = [0.25, 0.5, 0.75].map((f) => {
    const h = [];
    for (let k = -taps + 1; k <= taps; k++) {
      const t = k - f;
      h.push((Math.sin(Math.PI * t) / (Math.PI * t)) * (0.5 + 0.5 * Math.cos((Math.PI * t) / taps)));
    }
    return h;
  });
  let peak = 0;
  for (const c of channels) {
    let sp = 0;
    for (let i = 0; i < c.length; i++) { const a = Math.abs(c[i]); if (a > sp) sp = a; }
    peak = Math.max(peak, sp);
    const thresh = sp * 0.6; // só interpola perto dos picos
    for (let i = taps; i < c.length - taps; i++) {
      if (Math.abs(c[i]) < thresh && Math.abs(c[i + 1]) < thresh) continue;
      for (const h of phases) {
        let v = 0;
        for (let k = 0; k < h.length; k++) v += c[i + k - taps + 1] * h[k];
        if (Math.abs(v) > peak) peak = Math.abs(v);
      }
    }
  }
  return peak;
}

export const BANDS = [
  ['subgrave', 20, 60], ['grave', 60, 150], ['médio-grave', 150, 400], ['médio', 400, 1000],
  ['médio-agudo', 1000, 2500], ['presença', 2500, 5000], ['sibilância', 5000, 9000], ['ar', 9000, 20000],
];

/** Análise técnica completa de um sinal. */
export function analyze(channels, sr) {
  const n = channels[0].length;
  const nch = channels.length;
  let peak = 0, sumSq = 0, dc = 0, clipRuns = 0, clippedSamples = 0;
  for (const c of channels) {
    let run = 0;
    for (let i = 0; i < n; i++) {
      const v = c[i], a = Math.abs(v);
      if (a > peak) peak = a;
      sumSq += v * v; dc += v;
      if (a >= 0.999) { run++; clippedSamples++; if (run === 3) clipRuns++; } else run = 0;
    }
  }
  const rms = Math.sqrt(sumSq / Math.max(1, n * nch));
  const win = Math.round(sr * 0.05);
  const levels = [];
  for (let s = 0; s + win <= n; s += win) {
    let e = 0;
    for (const c of channels) for (let i = s; i < s + win; i++) e += c[i] * c[i];
    levels.push(gainToDb(Math.sqrt(e / (win * nch))));
  }
  const sorted = levels.slice().sort((a, b) => a - b);
  const pct = (f) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(f * sorted.length))] : -180);
  const silence = levels.length ? levels.filter((l) => l < -55).length / levels.length : 1;
  const noiseFloor = pct(0.08), active = pct(0.85);

  // Espectro médio (somente trechos ativos), no máximo ~600 janelas
  const N = 4096, w = hann(N);
  const power = new Float64Array(N / 2);
  const mono = new Float32Array(n);
  for (const c of channels) for (let i = 0; i < n; i++) mono[i] += c[i] / nch;
  const step = Math.max(N / 2, Math.floor((n - N) / 600));
  const gate = dbToGain(Math.max(-60, active - 30));
  let frames = 0;
  const re = new Float64Array(N), im = new Float64Array(N);
  for (let s = 0; s === 0 || s + N <= n; s += step) {
    let e = 0;
    for (let i = 0; i < N; i++) { const v = mono[s + i] || 0; re[i] = v * w[i]; im[i] = 0; e += v * v; }
    if (Math.sqrt(e / N) < gate && n > N) continue;
    fft(re, im);
    for (let k = 0; k < N / 2; k++) power[k] += re[k] * re[k] + im[k] * im[k];
    frames++;
  }
  let total = 0, centroidNum = 0;
  for (let k = 1; k < N / 2; k++) { total += power[k]; centroidNum += power[k] * ((k * sr) / N); }
  const bands = {};
  for (const [name, lo, hi] of BANDS) {
    let s = 0;
    for (let k = Math.max(1, Math.ceil((lo * N) / sr)); k < Math.min(N / 2, (hi * N) / sr); k++) s += power[k];
    bands[name] = total > 0 ? 10 * Math.log10(s / total + 1e-12) : -120;
  }
  // Ressonâncias: bins muito acima da média local suavizada
  const resonances = [];
  const lo = Math.ceil((80 * N) / sr), hi = Math.floor((8000 * N) / sr);
  for (let k = lo; k < hi; k++) {
    if (!(power[k] > power[k - 1] && power[k] >= power[k + 1])) continue;
    const span = Math.max(6, Math.round(k * 0.35));
    const vals = [];
    for (let j = Math.max(1, k - span); j <= Math.min(N / 2 - 1, k + span); j++) vals.push(power[j]);
    vals.sort((a, b) => a - b);
    const med = vals[vals.length >> 1] + 1e-20;
    const excess = 10 * Math.log10(power[k] / med);
    if (excess > 22 && power[k] > total * 0.03) resonances.push({ freq: Math.round((k * sr) / N), excess: +excess.toFixed(1) });
  }
  resonances.sort((a, b) => b.excess - a.excess);
  // Zumbido de rede elétrica nos trechos silenciosos
  let hum = null;
  const quiet = [];
  for (let i = 0; i < levels.length && quiet.length < 40; i++) if (levels[i] <= noiseFloor + 3) quiet.push(i * win);
  if (quiet.length > 4 && noiseFloor > -75) {
    const goertzel = (f) => {
      let tot = 0;
      for (const s of quiet) {
        let re_ = 0, im_ = 0;
        for (let i = 0; i < win; i++) { const a = (2 * Math.PI * f * i) / sr; re_ += mono[s + i] * Math.cos(a); im_ += mono[s + i] * Math.sin(a); }
        tot += re_ * re_ + im_ * im_;
      }
      return tot;
    };
    for (const f of [60, 50]) if (goertzel(f) > 12 * (goertzel(f * 0.55) + goertzel(f * 1.55) + 1e-12)) { hum = f; break; }
  }
  const lu = loudness(channels, sr);
  const r = (v, d = 1) => (Number.isFinite(v) ? +v.toFixed(d) : -120);
  return {
    duration: r(n / sr, 2), sampleRate: sr, channels: nch,
    peakDb: r(gainToDb(peak)), truePeakDb: r(gainToDb(truePeak(channels))), rmsDb: r(gainToDb(rms)),
    lufs: r(lu.integrated), momentaryMax: r(lu.momentaryMax), loudnessRange: r(lu.range),
    crestDb: r(gainToDb(peak) - gainToDb(rms)), dynamicRangeDb: r(pct(0.95) - pct(0.15)),
    noiseFloorDb: r(noiseFloor), snrDb: r(active - noiseFloor), silenceRatio: r(silence, 3),
    clipEvents: clipRuns, clippedSamples, dcOffset: r(dc / Math.max(1, n * nch), 5), hum,
    spectralCentroidHz: total > 0 ? Math.round(centroidNum / total) : 0,
    bandsDb: Object.fromEntries(Object.entries(bands).map(([k, v]) => [k, r(v)])),
    resonances: resonances.slice(0, 3), analyzedFrames: frames,
  };
}

/* ---------- Picos para desenho de forma de onda ---------- */
export const PEAK_BLOCK = 256;
export function peaksOf(channels, block = PEAK_BLOCK) {
  const n = channels[0].length, len = Math.ceil(n / block);
  const out = new Float32Array(len * 2);
  for (let b = 0; b < len; b++) {
    let mn = 0, mx = 0;
    for (const c of channels) for (let i = b * block, e = Math.min(n, i + block); i < e; i++) { if (c[i] < mn) mn = c[i]; if (c[i] > mx) mx = c[i]; }
    out[b * 2] = mn; out[b * 2 + 1] = mx;
  }
  return out;
}

/* ---------- WAV ---------- */
export function encodeWav(channels, sr, bits = 16, dither = true) {
  const n = channels[0].length, nch = channels.length, bytes = bits / 8;
  const dataSize = n * nch * bytes;
  const pad = dataSize & 1;
  if (dataSize > 0xfffffff0 - 44) throw new Error('O áudio excede o limite de 4 GB do formato WAV.');
  const buf = new ArrayBuffer(44 + dataSize + pad);
  const v = new DataView(buf);
  const str = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  str(0, 'RIFF'); v.setUint32(4, 36 + dataSize + pad, true); str(8, 'WAVEfmt ');
  v.setUint32(16, 16, true); v.setUint16(20, bits === 32 ? 3 : 1, true); v.setUint16(22, nch, true);
  v.setUint32(24, sr, true); v.setUint32(28, sr * nch * bytes, true); v.setUint16(32, nch * bytes, true); v.setUint16(34, bits, true);
  str(36, 'data'); v.setUint32(40, dataSize, true);
  let o = 44;
  const max = Math.pow(2, bits - 1);
  for (let i = 0; i < n; i++) {
    for (let c = 0; c < nch; c++) {
      const s = channels[c][i];
      if (bits === 32) { v.setFloat32(o, s, true); o += 4; continue; }
      // dither TPDF de 1 LSB apenas em 16 bits
      const d = dither && bits === 16 && s !== 0 ? Math.random() - Math.random() : 0;
      const q = clamp(Math.round(s * max + d), -max, max - 1);
      if (bits === 16) v.setInt16(o, q, true);
      else { v.setUint8(o, q & 255); v.setUint8(o + 1, (q >> 8) & 255); v.setUint8(o + 2, (q >> 16) & 255); }
      o += bytes;
    }
  }
  return new Uint8Array(buf);
}

export function decodeWav(u8) {
  const v = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const id = (o) => String.fromCharCode(u8[o], u8[o + 1], u8[o + 2], u8[o + 3]);
  if (u8.length < 44 || id(0) !== 'RIFF' || id(8) !== 'WAVE') throw new Error('Arquivo WAV inválido.');
  let o = 12, fmt = null;
  while (o + 8 <= u8.length) {
    const tag = id(o), size = v.getUint32(o + 4, true);
    if (tag === 'fmt ') {
      fmt = { type: v.getUint16(o + 8, true), channels: v.getUint16(o + 10, true), sampleRate: v.getUint32(o + 12, true), bits: v.getUint16(o + 22, true) };
      if (fmt.type === 0xfffe && size >= 40) fmt.type = v.getUint16(o + 32, true);
    } else if (tag === 'data') {
      if (!fmt || !fmt.channels) throw new Error('WAV sem bloco de formato.');
      const bytes = fmt.bits / 8, avail = Math.min(size, u8.length - o - 8);
      if (![1, 3].includes(fmt.type) || ![8, 16, 24, 32].includes(fmt.bits)) throw new Error('Codificação WAV não suportada.');
      const n = Math.floor(avail / (bytes * fmt.channels));
      const out = Array.from({ length: fmt.channels }, () => new Float32Array(n));
      let p = o + 8;
      for (let i = 0; i < n; i++) for (let c = 0; c < fmt.channels; c++, p += bytes) {
        let s;
        if (fmt.type === 3) s = v.getFloat32(p, true);
        else if (fmt.bits === 8) s = (u8[p] - 128) / 128;
        else if (fmt.bits === 16) s = v.getInt16(p, true) / 32768;
        else if (fmt.bits === 24) s = (((u8[p] | (u8[p + 1] << 8) | (u8[p + 2] << 16)) << 8) >> 8) / 8388608;
        else s = v.getInt32(p, true) / 2147483648;
        out[c][i] = s;
      }
      return { channels: out, sampleRate: fmt.sampleRate, bits: fmt.bits };
    }
    o += 8 + size + (size & 1);
  }
  throw new Error('WAV sem dados de áudio.');
}

/* ---------- Redução de ruído offline (porta espectral) ---------- */
export function reduceNoise(channels, sr, { amountDb = 18, sensitivity = 1.6, profile = null } = {}) {
  const N = 2048, H = N / 4, w = hann(N), floor = dbToGain(-amountDb);
  const frame = (c, s, re, im) => { for (let i = 0; i < N; i++) { re[i] = (c[s + i] || 0) * w[i]; im[i] = 0; } fft(re, im); };
  return channels.map((c) => {
    const n = c.length, re = new Float64Array(N), im = new Float64Array(N);
    const noise = new Float64Array(N / 2 + 1);
    const src = profile ? c.subarray(Math.floor(profile[0] * sr), Math.floor(profile[1] * sr)) : c;
    // perfil: trecho indicado ou os 12% de janelas mais silenciosas
    const cand = [];
    for (let s = 0; s + N <= src.length; s += H) { let e = 0; for (let i = s; i < s + N; i += 4) e += src[i] * src[i]; if (e > 1e-12) cand.push([e, s]); }
    cand.sort((a, b) => a[0] - b[0]);
    const use = cand.slice(0, profile ? cand.length : Math.max(1, Math.floor(cand.length * 0.12)));
    for (const [, s] of use) { frame(src, s, re, im); for (let k = 0; k <= N / 2; k++) noise[k] += Math.hypot(re[k], im[k]) / use.length; }
    const out = new Float32Array(n), norm = new Float32Array(n);
    const smooth = new Float64Array(N / 2 + 1).fill(1), g = new Float64Array(N / 2 + 1);
    for (let s = -N + H; s < n; s += H) {
      frame(c, s, re, im);
      for (let k = 0; k <= N / 2; k++) {
        const mag = Math.hypot(re[k], im[k]);
        const t = noise[k] * sensitivity;
        g[k] = mag > 0 ? clamp(1 - (t * t) / (mag * mag), floor, 1) : floor;
      }
      for (let k = 0; k <= N / 2; k++) {
        const m = (g[Math.max(0, k - 1)] + g[k] + g[Math.min(N / 2, k + 1)]) / 3;
        smooth[k] = m > smooth[k] ? m : smooth[k] * 0.6 + m * 0.4;
        re[k] *= smooth[k]; im[k] *= smooth[k];
        if (k > 0 && k < N / 2) { re[N - k] = re[k]; im[N - k] = -im[k]; }
      }
      fft(re, im, true);
      for (let i = 0; i < N; i++) { const j = s + i; if (j >= 0 && j < n) { out[j] += re[i] * w[i]; norm[j] += w[i] * w[i]; } }
    }
    for (let i = 0; i < n; i++) out[i] = norm[i] > 1e-6 ? out[i] / norm[i] : 0;
    return out;
  });
}

/* ---------- Altura (pitch) e formantes — vocoder de fase ---------- */
export function shiftVoice(channels, sr, { semitones = 0, formant = 0 } = {}) {
  const N = 2048, H = N / 8, w = hann(N), ratio = Math.pow(2, semitones / 12), fr = Math.pow(2, formant / 12);
  const lifter = Math.round(sr / 700); // corta a fonte glótica, preserva o envelope
  const half = N / 2, expct = (2 * Math.PI * H) / N;
  return channels.map((c) => {
    const n = c.length, out = new Float32Array(n), norm = new Float32Array(n);
    const re = new Float64Array(N), im = new Float64Array(N), cr = new Float64Array(N), ci = new Float64Array(N);
    const last = new Float64Array(half + 1), sum = new Float64Array(half + 1);
    const env = new Float64Array(half + 1), mag = new Float64Array(half + 1), freq = new Float64Array(half + 1);
    const sm = new Float64Array(half + 1), sf = new Float64Array(half + 1);
    for (let s = -N + H; s < n; s += H) {
      for (let i = 0; i < N; i++) { re[i] = (c[s + i] || 0) * w[i]; im[i] = 0; }
      fft(re, im);
      for (let k = 0; k <= half; k++) {
        mag[k] = Math.hypot(re[k], im[k]);
        const phase = Math.atan2(im[k], re[k]);
        let d = phase - last[k] - k * expct; last[k] = phase;
        d -= 2 * Math.PI * Math.round(d / (2 * Math.PI));
        freq[k] = k + d / expct;
      }
      for (let k = 0; k < N; k++) { cr[k] = Math.log(mag[k <= half ? k : N - k] + 1e-9); ci[k] = 0; }
      fft(cr, ci, true);
      for (let k = lifter; k <= N - lifter; k++) { cr[k] = 0; ci[k] = 0; }
      fft(cr, ci);
      for (let k = 0; k <= half; k++) env[k] = Math.exp(cr[k]);
      sm.fill(0); sf.fill(0);
      for (let k = 0; k <= half; k++) {
        const j = Math.round(k * ratio);
        if (j > half) break;
        const e = mag[k] / (env[k] + 1e-12);
        if (e >= sm[j]) sf[j] = freq[k] * ratio;
        sm[j] += e;
      }
      for (let k = 0; k <= half; k++) {
        const src = k / fr, a = Math.floor(src), t = src - a;
        const ev = a >= half ? env[half] * 0.1 : env[a] * (1 - t) + env[a + 1] * t;
        const m = sm[k] * ev;
        sum[k] += expct * (sm[k] ? sf[k] : k);
        re[k] = m * Math.cos(sum[k]); im[k] = m * Math.sin(sum[k]);
        if (k > 0 && k < half) { re[N - k] = re[k]; im[N - k] = -im[k]; }
      }
      im[0] = 0; im[half] = 0;
      fft(re, im, true);
      for (let i = 0; i < N; i++) { const j = s + i; if (j >= 0 && j < n) { out[j] += re[i] * w[i]; norm[j] += w[i] * w[i]; } }
    }
    let inE = 0, outE = 0;
    for (let i = 0; i < n; i++) { out[i] = norm[i] > 1e-6 ? out[i] / norm[i] : 0; inE += c[i] * c[i]; outE += out[i] * out[i]; }
    // iguala a energia à original sem permitir clipping
    let g = outE > 0 ? Math.sqrt(inE / outE) : 1, pk = 0;
    for (let i = 0; i < n; i++) pk = Math.max(pk, Math.abs(out[i]));
    if (pk * g > 0.99) g = 0.99 / pk;
    for (let i = 0; i < n; i++) out[i] *= g;
    return out;
  });
}

/** Deslocamento (em amostras) de `rec` em relação a `ref`, por correlação cruzada. */
export function findDelay(ref, rec, maxLag) {
  let best = 0, bestV = -Infinity, energy = 0;
  const idx = [];
  for (let i = 0; i < ref.length; i++) if (ref[i] !== 0) { idx.push(i); energy += ref[i] * ref[i]; }
  let recE = 0;
  for (let lag = 0; lag <= maxLag; lag++) {
    let s = 0, e = 0;
    for (const i of idx) { const v = rec[i + lag] || 0; s += ref[i] * v; e += v * v; }
    const score = s / Math.sqrt(e * energy + 1e-12);
    if (score > bestV) { bestV = score; best = lag; recE = e; }
  }
  return { lag: best, confidence: bestV, level: Math.sqrt(recE / Math.max(1, idx.length)) };
}

/** Automação de "ducking": abaixa a música enquanto a voz está presente. */
export function duckingPoints(channels, sr, { amountDb = -12, thresholdDb = -42, attack = 0.15, release = 0.6 } = {}) {
  const win = Math.round(sr * 0.05), n = channels[0].length, spans = [];
  for (let s = 0; s < n; s += win) {
    let e = 0; const end = Math.min(n, s + win);
    for (const c of channels) for (let i = s; i < end; i++) e += c[i] * c[i];
    if (gainToDb(Math.sqrt(e / ((end - s) * channels.length))) > thresholdDb) {
      const a = s / sr, b = end / sr, prev = spans[spans.length - 1];
      if (prev && a - prev[1] <= attack + release) prev[1] = b; else spans.push([a, b]);
    }
  }
  const pts = [];
  for (const [a, b] of spans) {
    pts.push({ t: Math.max(0, a - attack), db: 0 }, { t: a, db: amountDb }, { t: b, db: amountDb }, { t: b + release, db: 0 });
  }
  return pts;
}
