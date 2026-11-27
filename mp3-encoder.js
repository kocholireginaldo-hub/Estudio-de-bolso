// Codificador MP3 (MPEG-1 Layer III, CBR) escrito para este projeto.
// Blocos longos, estéreo ou joint-stereo M/S, sem modelo psicoacústico: use 192 kbps ou mais para música.
import { HUFF, WINDOW } from './mp3-tables.js';

const BITRATES = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320];
const SR_INDEX = { 44100: 0, 48000: 1, 32000: 2 };
export const MP3_RATES = [44100, 48000, 32000];
const SFB = {
  44100: [0, 4, 8, 12, 16, 20, 24, 30, 36, 44, 52, 62, 74, 90, 110, 134, 162, 196, 238, 288, 342, 418, 576],
  48000: [0, 4, 8, 12, 16, 20, 24, 30, 36, 42, 50, 60, 72, 88, 106, 128, 156, 190, 230, 276, 330, 384, 576],
  32000: [0, 4, 8, 12, 16, 20, 24, 30, 36, 44, 54, 66, 82, 102, 126, 156, 194, 240, 296, 364, 448, 550, 576],
};

const C = Float64Array.from(WINDOW, (v) => v / 1e6);
const MATRIX = new Float64Array(32 * 64);
for (let i = 0; i < 32; i++) for (let k = 0; k < 64; k++) MATRIX[i * 64 + k] = Math.cos(((2 * i + 1) * (k - 16) * Math.PI) / 64);
const MDCT = new Float64Array(18 * 36);
for (let k = 0; k < 18; k++) for (let n = 0; n < 36; n++)
  MDCT[k * 36 + n] = (Math.sin((Math.PI / 36) * (n + 0.5)) * Math.cos((Math.PI / 72) * (2 * n + 19) * (2 * k + 1))) / 9;
const AA = [-0.6, -0.535, -0.33, -0.185, -0.095, -0.041, -0.0142, -0.0037].map((c) => [1 / Math.hypot(1, c), c / Math.hypot(1, c)]);

class BitWriter {
  constructor(size) { this.buf = new Uint8Array(size); this.pos = 0; }
  write(value, bits) {
    for (let i = bits - 1; i >= 0; i--, this.pos++) if ((value >>> i) & 1) this.buf[this.pos >> 3] |= 128 >> (this.pos & 7);
  }
}

class Channel {
  constructor() {
    this.fifo = new Float64Array(1024); this.at = 0;
    this.prev = new Float64Array(576); this.cur = new Float64Array(576);
  }
  /** 576 amostras -> 576 linhas espectrais */
  analyze(pcm, offset, xr) {
    const y = new Float64Array(64), cur = this.cur, fifo = this.fifo;
    for (let slot = 0; slot < 18; slot++) {
      this.at = (this.at + 480) & 511;
      for (let i = 0; i < 32; i++) { const j = (this.at + 31 - i) & 511; fifo[j] = fifo[j + 512] = pcm[offset + slot * 32 + i] || 0; }
      const base = this.at;
      for (let j = 0; j < 64; j++) {
        let s = 0;
        for (let k = j; k < 512; k += 64) s += fifo[base + k] * C[k];
        y[j] = s;
      }
      for (let sb = 0; sb < 32; sb++) {
        let s = 0; const m = sb * 64;
        for (let k = 0; k < 64; k++) s += MATRIX[m + k] * y[k];
        cur[sb * 18 + slot] = sb & 1 && slot & 1 ? -s : s; // inversão de frequência
      }
    }
    for (let sb = 0; sb < 32; sb++) {
      const o = sb * 18;
      for (let k = 0; k < 18; k++) {
        let s = 0; const m = k * 36;
        for (let n = 0; n < 18; n++) s += MDCT[m + n] * this.prev[o + n] + MDCT[m + 18 + n] * cur[o + n];
        xr[o + k] = s;
      }
    }
    for (let sb = 1; sb < 32; sb++) for (let i = 0; i < 8; i++) {
      const a = sb * 18 - 1 - i, b = sb * 18 + i, [cs, ca] = AA[i], u = xr[a], d = xr[b];
      xr[a] = u * cs + d * ca; xr[b] = d * cs - u * ca;
    }
    this.cur = this.prev; this.prev = cur;
  }
}

function pairBits(ix, from, to, t) {
  const [dim, linbits, h] = HUFF[t];
  let bits = 0;
  for (let i = from; i < to; i += 2) {
    let x = ix[i], y = ix[i + 1];
    if (x) bits++; if (y) bits++;
    if (t > 15) { if (x > 14) { x = 15; bits += linbits; } if (y > 14) { y = 15; bits += linbits; } }
    bits += h.l[x * dim + y];
  }
  return bits;
}

function chooseTable(ix, from, to) {
  let max = 0;
  for (let i = from; i < to; i++) if (ix[i] > max) max = ix[i];
  if (!max) return [0, 0];
  const cand = [];
  if (max < 15) { for (let t = 1; t < 16; t++) if (HUFF[t] && HUFF[t][0] > max) cand.push(t); }
  else {
    if (max === 15) cand.push(13, 15);
    for (const start of [16, 24]) for (let t = start; t < start + 8; t++) if ((1 << HUFF[t][1]) - 1 >= max - 15) { cand.push(t); break; }
  }
  let best = cand[0], bestBits = Infinity;
  for (const t of cand) { const b = pairBits(ix, from, to, t); if (b < bestBits) { bestBits = b; best = t; } }
  return [best, bestBits];
}

/** Quantiza com um ganho global e descreve as regiões de Huffman. */
function quantize(x34, ix, gain, sfb) {
  const step = Math.pow(2, -(gain - 210) * 0.1875);
  for (let i = 0; i < 576; i++) { const q = (x34[i] * step + 0.4054) | 0; if (q > 8191 + 14) return null; ix[i] = q; }
  let end = 576;
  while (end > 1 && !ix[end - 1] && !ix[end - 2]) end -= 2;
  let count1 = 0, big = end;
  while (big > 3 && ix[big - 1] <= 1 && ix[big - 2] <= 1 && ix[big - 3] <= 1 && ix[big - 4] <= 1) { big -= 4; count1++; }
  let bitsA = 0, bitsB = 0;
  for (let i = big; i < end; i += 4) {
    const v = ix[i], w = ix[i + 1], x = ix[i + 2], y = ix[i + 3], p = v * 8 + w * 4 + x * 2 + y, signs = v + w + x + y;
    bitsA += HUFF[32][2].l[p] + signs; bitsB += HUFF[33][2].l[p] + signs;
  }
  let bands = 0;
  while (sfb[bands] < big) bands++;
  let r0 = 0, r1 = 0;
  if (big) { r0 = Math.min(15, Math.max(0, Math.floor(bands / 3) - 1)); r1 = Math.min(7, Math.max(0, Math.floor(bands / 3) - 1)); }
  const a1 = Math.min(big, sfb[Math.min(22, r0 + 1)]), a2 = Math.min(big, sfb[Math.min(22, r0 + r1 + 2)]);
  const t0 = chooseTable(ix, 0, a1), t1 = chooseTable(ix, a1, a2), t2 = chooseTable(ix, a2, big);
  return {
    gain, big, end, a1, a2, r0, r1, tables: [t0[0], t1[0], t2[0]], count1Table: bitsB < bitsA ? 1 : 0,
    bits: t0[1] + t1[1] + t2[1] + Math.min(bitsA, bitsB),
  };
}

function encodeGranule(xr, budget, sfb) {
  const x34 = new Float64Array(576), ix = new Int32Array(576);
  let max = 0;
  for (let i = 0; i < 576; i++) { const a = Math.abs(xr[i]); x34[i] = Math.sqrt(a * Math.sqrt(a)); if (x34[i] > max) max = x34[i]; }
  let lo = 0, hi = 255, best = null;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1, q = max ? quantize(x34, ix, mid, sfb) : null;
    if (!max) break;
    if (q && q.bits <= budget) { best = q; hi = mid - 1; } else lo = mid + 1;
  }
  if (best) { quantize(x34, ix, best.gain, sfb); return { ...best, ix, xr }; }
  return { gain: 210, big: 0, end: 0, a1: 0, a2: 0, r0: 0, r1: 0, tables: [0, 0, 0], count1Table: 0, bits: 0, ix: new Int32Array(576), xr };
}

function writeHuffman(bw, g) {
  const { ix, xr } = g;
  const sign = (i) => bw.write(xr[i] < 0 ? 1 : 0, 1);
  const regions = [[0, g.a1], [g.a1, g.a2], [g.a2, g.big]];
  for (let r = 0; r < 3; r++) {
    const t = g.tables[r];
    if (!t) continue;
    const [dim, linbits, h] = HUFF[t];
    for (let i = regions[r][0]; i < regions[r][1]; i += 2) {
      let x = ix[i], y = ix[i + 1], lx = 0, ly = 0;
      if (t > 15) { if (x > 14) { lx = x - 15; x = 15; } if (y > 14) { ly = y - 15; y = 15; } }
      bw.write(h.c[x * dim + y], h.l[x * dim + y]);
      if (t > 15 && x === 15) bw.write(lx, linbits);
      if (x) sign(i);
      if (t > 15 && y === 15) bw.write(ly, linbits);
      if (y) sign(i + 1);
    }
  }
  const h = HUFF[32 + g.count1Table][2];
  for (let i = g.big; i < g.end; i += 4) {
    const p = ix[i] * 8 + ix[i + 1] * 4 + ix[i + 2] * 2 + ix[i + 3];
    bw.write(h.c[p], h.l[p]);
    for (let k = 0; k < 4; k++) if (ix[i + k]) sign(i + k);
  }
}

/**
 * channels: 1 ou 2 Float32Array em [-1, 1]. Retorna um Uint8Array com o arquivo MP3.
 */
export function encodeMp3(channels, sampleRate, kbps = 192, onProgress = null) {
  if (!(sampleRate in SR_INDEX)) throw new Error('MP3 aceita 32, 44,1 ou 48 kHz.');
  const brIndex = BITRATES.indexOf(kbps);
  if (brIndex < 1) throw new Error('Taxa de bits MP3 inválida.');
  const nch = Math.min(2, channels.length), n = channels[0].length;
  const DELAY = 528; // atraso do codificador, declarado no cabeçalho para duração exata na reimportação
  const frames = Math.ceil((n + DELAY + 529) / 1152) || 1;
  const padding = frames * 1152 - n - DELAY;
  const sfb = SFB[sampleRate];
  const sideBytes = nch === 1 ? 17 : 32;
  const baseLen = Math.floor((144000 * kbps) / sampleRate), remainder = (144000 * kbps) % sampleRate;
  const lowpass = kbps >= 256 ? 20000 : kbps >= 192 ? 19000 : kbps >= 160 ? 17500 : kbps >= 128 ? 16500 : kbps >= 96 ? 15000 : 11000;
  const cutoff = Math.min(576, Math.ceil((lowpass / (sampleRate / 2)) * 576));

  const pcm = channels.slice(0, nch).map((c) => { const p = new Float32Array(frames * 1152); p.set(c.subarray(0, Math.min(n, p.length))); return p; });
  const state = pcm.map(() => new Channel());
  const chunks = [];
  let acc = 0;
  const header = (bw, pad, mode, ext) => {
    bw.write(0x7ff, 11); bw.write(3, 2); bw.write(1, 2); bw.write(1, 1);
    bw.write(brIndex, 4); bw.write(SR_INDEX[sampleRate], 2); bw.write(pad, 1); bw.write(0, 1);
    bw.write(mode, 2); bw.write(ext, 2); bw.write(0, 1); bw.write(1, 1); bw.write(0, 2);
  };

  for (let f = 0; f < frames; f++) {
    acc += remainder;
    let pad = 0;
    if (acc >= sampleRate) { acc -= sampleRate; pad = 1; }
    const len = baseLen + pad;
    const spectra = [0, 1].map(() => state.map((s, ch) => {
      const xr = new Float64Array(576);
      return { s, ch, xr };
    }));
    for (let gr = 0; gr < 2; gr++) for (const item of spectra[gr]) {
      item.s.analyze(pcm[item.ch], f * 1152 + gr * 576, item.xr);
      item.xr.fill(0, cutoff);
    }
    // decide M/S para o quadro inteiro
    let ms = false;
    if (nch === 2) {
      let mid = 0, side = 0;
      for (let gr = 0; gr < 2; gr++) for (let i = 0; i < 576; i++) {
        const l = spectra[gr][0].xr[i], r = spectra[gr][1].xr[i];
        mid += (l + r) * (l + r); side += (l - r) * (l - r);
      }
      ms = side < mid * 0.2;
      if (ms) for (let gr = 0; gr < 2; gr++) for (let i = 0; i < 576; i++) {
        const l = spectra[gr][0].xr[i], r = spectra[gr][1].xr[i];
        spectra[gr][0].xr[i] = (l + r) * Math.SQRT1_2; spectra[gr][1].xr[i] = (l - r) * Math.SQRT1_2;
      }
    }
    let available = (len - 4 - sideBytes) * 8;
    let left = 2 * nch;
    const granules = [];
    for (let gr = 0; gr < 2; gr++) {
      granules.push([]);
      for (let ch = 0; ch < nch; ch++, left--) {
        let share = available / left;
        if (ms) share *= ch === 0 ? 1.3 : 0.76;
        const g = encodeGranule(spectra[gr][ch].xr, Math.min(4095, Math.floor(Math.min(share, available))), sfb);
        available -= g.bits;
        granules[gr].push(g);
      }
    }
    const bw = new BitWriter(len);
    header(bw, pad, nch === 1 ? 3 : ms ? 1 : 0, ms ? 2 : 0);
    bw.write(0, 9); bw.write(0, nch === 1 ? 5 : 3);
    for (let ch = 0; ch < nch; ch++) bw.write(0, 4);
    for (let gr = 0; gr < 2; gr++) for (const g of granules[gr]) {
      bw.write(g.bits, 12); bw.write(g.big >> 1, 9); bw.write(g.gain, 8); bw.write(0, 4); bw.write(0, 1);
      for (const t of g.tables) bw.write(t, 5);
      bw.write(g.r0, 4); bw.write(g.r1, 3); bw.write(0, 2); bw.write(g.count1Table, 1);
    }
    for (let gr = 0; gr < 2; gr++) for (const g of granules[gr]) writeHuffman(bw, g);
    chunks.push(bw.buf);
    if (onProgress && (f & 63) === 0) onProgress(f / frames);
  }

  // Quadro "Info" com atraso/preenchimento (formato LAME), para duração exata na reimportação
  const info = new BitWriter(baseLen);
  header(info, 0, nch === 1 ? 3 : 0, 0);
  let o = 4 + sideBytes;
  const put = (bytes) => { info.buf.set(bytes, o); o += bytes.length; };
  const ascii = (s) => Array.from(s, (c) => c.charCodeAt(0));
  const u32 = (v) => [(v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255];
  const total = chunks.reduce((s, c) => s + c.length, baseLen);
  put(ascii('Info')); put(u32(3)); put(u32(frames)); put(u32(total));
  put(ascii('LAME3.100')); o += 12;
  const p = Math.min(4095, padding);
  put([(DELAY >> 4) & 255, ((DELAY & 15) << 4) | ((p >> 8) & 15), p & 255]);

  const out = new Uint8Array(total);
  out.set(info.buf, 0);
  let at = baseLen;
  for (const c of chunks) { out.set(c, at); at += c.length; }
  return out;
}
