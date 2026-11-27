// Processadores AudioWorklet: rodam na thread de áudio, também na renderização offline.
const dbg = (db) => Math.pow(10, db / 20);
const coef = (seconds) => Math.exp(-1 / (Math.max(0.0001, seconds) * sampleRate));

class Base extends AudioWorkletProcessor {
  constructor(options) {
    super();
    this.p = { ...(options.processorOptions || {}) };
    this.alive = true; this.tick = 0; this.gr = 0;
    this.port.onmessage = (e) => {
      if (e.data.stop) this.alive = false;
      else if (e.data.params) { Object.assign(this.p, e.data.params); this.changed?.(); }
      else this.message?.(e.data);
    };
  }
  report() { if (++this.tick >= 24) { this.tick = 0; this.port.postMessage({ reduction: this.gr }); this.gr = 0; } }
  process(inputs, outputs) {
    const out = outputs[0], inp = inputs[0];
    const n = out[0].length;
    if (!this.zero || this.zero.length !== n) this.zero = new Float32Array(n);
    const src = out.map((_, c) => inp[c] || inp[0] || this.zero);
    this.run(src, out, n);
    return this.alive;
  }
}

class Compressor extends Base {
  constructor(o) { super(o); this.env = 0; }
  run(x, y, n) {
    const { threshold, ratio, attack, release, knee, makeup } = this.p;
    const a = coef(attack / 1000), r = coef(release / 1000), mk = dbg(makeup), slope = 1 - 1 / ratio;
    for (let i = 0; i < n; i++) {
      let pk = 0;
      for (let c = 0; c < x.length; c++) pk = Math.max(pk, Math.abs(x[c][i]));
      const over = 20 * Math.log10(pk + 1e-9) - threshold;
      let want = 0;
      if (2 * over >= knee) want = over * slope;
      else if (2 * over > -knee) want = (slope * (over + knee / 2) ** 2) / (2 * knee);
      const k = want > this.env ? a : r;
      this.env = want + (this.env - want) * k;
      if (this.env > this.gr) this.gr = this.env;
      const g = dbg(-this.env) * mk;
      for (let c = 0; c < y.length; c++) y[c][i] = x[c][i] * g;
    }
    this.report();
  }
}

// Limitador com antecipação: mínimo deslizante + média móvel garantem que o teto não é ultrapassado.
class Limiter extends Base {
  constructor(o) {
    super(o);
    this.L = Math.max(1, Math.round(sampleRate * 0.005));
    this.delay = [new Float32Array(this.L), new Float32Array(this.L)];
    this.avg = new Float64Array(this.L).fill(1); this.sum = this.L;
    this.q = []; this.head = 0; this.t = 0; this.held = 1;
  }
  run(x, y, n) {
    const ceil = dbg(this.p.ceiling), drive = dbg(this.p.gain), rel = 1 - coef(this.p.release / 1000), L = this.L;
    for (let i = 0; i < n; i++) {
      let pk = 0;
      for (let c = 0; c < x.length; c++) pk = Math.max(pk, Math.abs(x[c][i] * drive));
      const need = pk > ceil ? ceil / pk : 1;
      const q = this.q;
      while (q.length > this.head && q[q.length - 1][1] >= need) q.pop();
      q.push([this.t, need]);
      while (q[this.head][0] <= this.t - L) this.head++;
      if (this.head > 512) { q.splice(0, this.head); this.head = 0; }
      const min = this.q[this.head][1];
      this.held = Math.min(min, this.held + (1 - this.held) * rel);
      const at = this.t % L;
      this.sum += this.held - this.avg[at]; this.avg[at] = this.held;
      const g = Math.min(1, this.sum / L);
      const rd = (this.t + 1) % L; // atraso de L-1 amostras
      for (let c = 0; c < y.length; c++) {
        this.delay[c][at] = x[c][i] * drive;
        y[c][i] = Math.max(-ceil, Math.min(ceil, this.delay[c][rd] * g));
      }
      const red = -20 * Math.log10(g + 1e-9);
      if (red > this.gr) this.gr = red;
      this.t++;
    }
    this.report();
  }
}

class Gate extends Base {
  constructor(o) { super(o); this.env = 0; this.g = 0; this.hold = 0; this.open = false; }
  run(x, y, n) {
    const { threshold, attack, hold, release, range } = this.p;
    const th = dbg(threshold), close = th * dbg(-4), floor = dbg(range), a = coef(attack / 1000), r = coef(release / 1000), d = coef(0.01);
    for (let i = 0; i < n; i++) {
      let pk = 0;
      for (let c = 0; c < x.length; c++) pk = Math.max(pk, Math.abs(x[c][i]));
      this.env = pk > this.env ? pk : pk + (this.env - pk) * d;
      if (this.env >= th) { this.open = true; this.hold = (hold / 1000) * sampleRate; }
      else if (this.env < close) { if (this.hold > 0) this.hold--; else this.open = false; }
      const t = this.open ? 1 : floor;
      this.g = t + (this.g - t) * (t > this.g ? a : r);
      const red = -20 * Math.log10(this.g + 1e-9);
      if (red > this.gr) this.gr = red;
      for (let c = 0; c < y.length; c++) y[c][i] = x[c][i] * this.g;
    }
    this.report();
  }
}

class DeEsser extends Base {
  constructor(o) { super(o); this.z = [[0, 0, 0, 0], [0, 0, 0, 0]]; this.env = 0; this.changed(); }
  changed() {
    const w = (2 * Math.PI * Math.min(this.p.freq, sampleRate * 0.45)) / sampleRate, al = Math.sin(w) / (2 * 0.707), cs = Math.cos(w), a0 = 1 + al;
    this.c = [(1 + cs) / 2 / a0, -(1 + cs) / a0, (1 + cs) / 2 / a0, (-2 * cs) / a0, (1 - al) / a0];
  }
  run(x, y, n) {
    const { threshold, range } = this.p, a = coef(0.001), r = coef(0.06), [b0, b1, b2, a1, a2] = this.c;
    const hi = this.hi || (this.hi = [0, 0]);
    for (let i = 0; i < n; i++) {
      let pk = 0;
      for (let c = 0; c < y.length; c++) {
        const z = this.z[c], v = x[c][i];
        const h = b0 * v + b1 * z[0] + b2 * z[1] - a1 * z[2] - a2 * z[3];
        z[1] = z[0]; z[0] = v; z[3] = z[2]; z[2] = h; hi[c] = h; pk = Math.max(pk, Math.abs(h));
      }
      this.env = pk + (this.env - pk) * (pk > this.env ? a : r);
      const over = 20 * Math.log10(this.env + 1e-9) - threshold;
      const red = Math.max(0, Math.min(range, over * 0.8));
      if (red > this.gr) this.gr = red;
      const g = dbg(-red);
      for (let c = 0; c < y.length; c++) y[c][i] = x[c][i] - hi[c] * (1 - g);
    }
    this.report();
  }
}

function fft(re, im, inv) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = ((inv ? 2 : -2) * Math.PI) / len, wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k, b = a + len / 2, xr = re[b] * cr - im[b] * ci, xi = re[b] * ci + im[b] * cr;
        re[b] = re[a] - xr; im[b] = im[a] - xi; re[a] += xr; im[a] += xi;
        const t = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = t;
      }
    }
  }
  if (inv) for (let i = 0; i < n; i++) re[i] /= n;
}

const NR = 1024, HOP = 256;
class Denoise extends Base {
  constructor(o) {
    super(o);
    this.w = Float64Array.from({ length: NR }, (_, i) => Math.sqrt(0.5 - 0.5 * Math.cos((2 * Math.PI * i) / NR)));
    this.ch = [0, 1].map(() => ({ in: new Float32Array(NR), out: new Float32Array(NR), pow: new Float64Array(NR / 2 + 1), noise: new Float64Array(NR / 2 + 1).fill(-1), g: new Float64Array(NR / 2 + 1).fill(1) }));
    this.pos = 0; this.re = new Float64Array(NR); this.im = new Float64Array(NR);
  }
  frame(s) {
    const { re, im, w } = this, floor = dbg(-this.p.amount), sens = this.p.sensitivity;
    for (let i = 0; i < NR; i++) { re[i] = s.in[(this.pos + i) % NR] * w[i]; im[i] = 0; }
    fft(re, im, false);
    for (let k = 0; k <= NR / 2; k++) {
      const p = re[k] * re[k] + im[k] * im[k];
      s.pow[k] = 0.8 * s.pow[k] + 0.2 * p;
      // estatística de mínimos: desce na hora, sobe ~3 dB/s
      if (s.noise[k] < 0 || s.pow[k] < s.noise[k]) s.noise[k] = s.pow[k] + 1e-15; else s.noise[k] *= 1.0037;
      const t = s.noise[k] * sens * sens * 2;
      const g = p > 0 ? Math.max(floor, Math.min(1, 1 - t / (s.pow[k] + 1e-15))) : floor;
      s.g[k] = g > s.g[k] ? 0.4 * s.g[k] + 0.6 * g : 0.75 * s.g[k] + 0.25 * g;
      re[k] *= s.g[k]; im[k] *= s.g[k];
      if (k > 0 && k < NR / 2) { re[NR - k] = re[k]; im[NR - k] = -im[k]; }
    }
    fft(re, im, true);
    for (let i = 0; i < NR; i++) s.out[(this.pos + i) % NR] += (re[i] * w[i]) / 2;
  }
  run(x, y, n) {
    for (let i = 0; i < n; i++) {
      for (let c = 0; c < y.length; c++) {
        const s = this.ch[c];
        y[c][i] = s.out[this.pos]; s.out[this.pos] = 0; s.in[this.pos] = x[c][i];
      }
      this.pos = (this.pos + 1) % NR;
      if (this.pos % HOP === 0) for (let c = 0; c < y.length; c++) this.frame(this.ch[c]);
    }
  }
}

// Alteração de altura em tempo real (duas cabeças de leitura em fusão cruzada).
class Pitch extends Base {
  constructor(o) { super(o); this.size = 1 << 15; this.buf = [new Float32Array(this.size), new Float32Array(this.size)]; this.w = 0; this.ph = 0; }
  run(x, y, n) {
    const ratio = Math.pow(2, this.p.semitones / 12), mix = this.p.mix, W = sampleRate * 0.06, mask = this.size - 1;
    for (let i = 0; i < n; i++) {
      this.ph = (this.ph + (1 - ratio) / W + 1) % 1;
      for (let c = 0; c < y.length; c++) {
        const b = this.buf[c]; b[this.w] = x[c][i];
        let v = 0;
        for (let h = 0; h < 2; h++) {
          const ph = (this.ph + h * 0.5) % 1;
          const r = this.w - (ph * W + 2) + this.size, k = Math.floor(r), f = r - k;
          const s = b[k & mask] * (1 - f) + b[(k + 1) & mask] * f;
          v += s * Math.sin(Math.PI * ph) ** 2;
        }
        y[c][i] = x[c][i] * (1 - mix) + v * mix;
      }
      this.w = (this.w + 1) & mask;
    }
  }
}

// Captura sem processamento: envia o sinal cru, com o número do quadro no relógio de áudio.
class Capture extends AudioWorkletProcessor {
  constructor() {
    super(); this.on = false; this.alive = true; this.buf = null; this.fill = 0; this.start = 0;
    this.port.onmessage = (e) => {
      if (e.data.cmd === 'start') { this.on = true; this.buf = null; }
      if (e.data.cmd === 'stop') { this.flush(); this.on = false; this.port.postMessage({ done: true }); }
      if (e.data.cmd === 'close') this.alive = false;
    };
  }
  flush() {
    if (this.buf && this.fill) {
      const data = this.buf.map((b) => b.slice(0, this.fill));
      this.port.postMessage({ frame: this.start, data }, data.map((d) => d.buffer));
    }
    this.buf = null; this.fill = 0;
  }
  process(inputs) {
    const x = inputs[0];
    if (this.on && x.length) {
      const n = x[0].length;
      if (!this.buf || this.buf.length !== x.length) { this.flush(); this.buf = x.map(() => new Float32Array(2048)); this.start = currentFrame; }
      for (let c = 0; c < x.length; c++) this.buf[c].set(x[c], this.fill);
      this.fill += n;
      if (this.fill >= 2048) this.flush();
    }
    return this.alive;
  }
}

registerProcessor('studio-compressor', Compressor);
registerProcessor('studio-limiter', Limiter);
registerProcessor('studio-gate', Gate);
registerProcessor('studio-deesser', DeEsser);
registerProcessor('studio-denoise', Denoise);
registerProcessor('studio-pitch', Pitch);
registerProcessor('studio-capture', Capture);
