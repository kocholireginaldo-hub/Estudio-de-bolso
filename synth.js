// Instrumentos e bateria sintetizados no próprio aparelho (sem amostras de terceiros).
// O mesmo código toca ao vivo e renderiza as performances gravadas.

const cache = new Map();
const cached = (key, make) => { let v = cache.get(key); if (!v) { v = make(); cache.set(key, v); if (cache.size > 220) cache.delete(cache.keys().next().value); } return v; };
export const midiHz = (m) => 440 * Math.pow(2, (m - 69) / 12);

function rng(seed) { return () => ((seed = (seed * 16807) % 2147483647) / 1073741823.5 - 1); }

function toBuffer(sr, data, peak = 0.9) {
  let m = 0;
  for (let i = 0; i < data.length; i++) m = Math.max(m, Math.abs(data[i]));
  const g = m > 0 ? peak / m : 1, fade = Math.min(data.length, Math.round(sr * 0.008));
  for (let i = 0; i < data.length; i++) data[i] *= g;
  for (let i = 0; i < fade; i++) data[data.length - 1 - i] *= i / fade;
  const b = new AudioBuffer({ numberOfChannels: 1, length: data.length, sampleRate: sr });
  b.copyToChannel(data, 0);
  return b;
}

/* ---------- Instrumentos de decaimento: gerados nota a nota ---------- */
function pianoTone(sr, midi) {
  const f = midiHz(midi), dur = Math.max(1.2, 5.5 - (midi - 36) * 0.06), n = Math.round(sr * dur), out = new Float32Array(n);
  const B = 0.00035;
  for (let k = 1; k <= 18; k++) {
    const fk = k * f * Math.sqrt(1 + B * k * k);
    if (fk > sr * 0.45) break;
    const amp = Math.pow(k, -1.35) * Math.abs(Math.sin((Math.PI * k) / 8.3)) + 0.02 / k;
    const decay = 1.1 + k * 0.38 + (midi - 48) * 0.025;
    for (const [det, g] of [[1, 0.65], [1.0009, 0.35]]) {
      const w = (2 * Math.PI * fk * det) / sr, d = Math.exp(-decay / sr), c = 2 * Math.cos(w);
      let y1 = Math.sin(-w + k), y2 = Math.sin(-2 * w + k), env = amp * g;
      for (let i = 0; i < n; i++) { const y = c * y1 - y2; y2 = y1; y1 = y; out[i] += y * env; env *= d; }
    }
  }
  const r = rng(midi + 5); let lp = 0;
  for (let i = 0; i < sr * 0.03; i++) { lp += 0.25 * (r() - lp); out[i] += lp * 0.25 * Math.exp(-i / (sr * 0.006)); }
  for (let i = 0; i < sr * 0.002; i++) out[i] *= i / (sr * 0.002);
  return toBuffer(sr, out, 0.75);
}

function pluck(sr, midi, { bright, sustain, dur, pickPos }) {
  const f = midiHz(midi), n = Math.round(sr * dur), out = new Float32Array(n);
  const period = sr / f - 0.5, N = Math.floor(period), frac = period - N, ap = (1 - frac) / (1 + frac);
  const line = new Float32Array(N), r = rng(midi * 31 + 1);
  let lp = 0;
  for (let i = 0; i < N; i++) { lp += bright * (r() - lp); line[i] = lp; }
  const off = Math.max(1, Math.floor(N * pickPos)), copy = line.slice();
  for (let i = 0; i < N; i++) line[i] = copy[i] - copy[(i + off) % N];
  const loss = Math.pow(0.001, 1 / (f * sustain));
  let prev = 0, apX = 0, apY = 0, p = 0;
  for (let i = 0; i < n; i++) {
    const v = line[p], avg = loss * 0.5 * (v + prev); prev = v;
    const y = ap * avg + apX - ap * apY; apX = avg; apY = y;
    line[p] = y; out[i] = v; p = (p + 1) % N;
  }
  return toBuffer(sr, out, 0.75);
}

function mallet(sr, midi) {
  const f = midiHz(midi), n = Math.round(sr * 1.6), out = new Float32Array(n);
  for (const [r, a, d] of [[1, 1, 4], [3.93, 0.35, 14], [9.2, 0.12, 30]]) {
    if (f * r > sr * 0.45) continue;
    for (let i = 0; i < n; i++) out[i] += a * Math.sin((2 * Math.PI * f * r * i) / sr) * Math.exp((-d * i) / sr) * Math.min(1, i / (sr * 0.002));
  }
  return toBuffer(sr, out, 0.7);
}

export const INSTRUMENTS = {
  piano: { name: 'Piano acústico', buffer: pianoTone, release: 0.25, trackType: 'piano' },
  epiano: { name: 'Piano elétrico', fm: true, release: 0.2, trackType: 'teclado' },
  organ: { name: 'Órgão', osc: { partials: [0, 1, 0.8, 0.55, 0.45, 0, 0.3, 0, 0.28], voices: [[0, 'wave']], attack: 0.012, release: 0.07, cutoff: 6500, vibrato: [6.2, 5], gain: 0.2 }, trackType: 'teclado' },
  accordion: { name: 'Sanfona / acordeão', osc: { partials: [0, 1, 0.7, 0.85, 0.4, 0.6, 0.25, 0.35, 0.18, 0.2, 0.1, 0.12], voices: [[-9, 'wave'], [10, 'wave'], [-1200, 'wave']], attack: 0.05, release: 0.12, cutoff: 3800, vibrato: [5.1, 3], gain: 0.12 }, trackType: 'teclado' },
  bass: { name: 'Baixo elétrico', buffer: (sr, m) => pluck(sr, m, { bright: 0.28, sustain: 3.2, dur: 3, pickPos: 0.18 }), release: 0.08, trackType: 'baixo' },
  guitar: { name: 'Violão', buffer: (sr, m) => pluck(sr, m, { bright: 0.55, sustain: 3.6, dur: 3.5, pickPos: 0.13 }), release: 0.18, trackType: 'violao' },
  strings: { name: 'Cordas', osc: { voices: [[-11, 'sawtooth'], [0, 'sawtooth'], [12, 'sawtooth']], attack: 0.28, release: 0.45, cutoff: 3000, vibrato: [5.3, 7], gain: 0.1 }, trackType: 'instrumento' },
  lead: { name: 'Sintetizador solo', osc: { voices: [[-6, 'sawtooth'], [6, 'square']], attack: 0.006, release: 0.1, cutoff: 900, env: 4200, q: 6, gain: 0.13 }, trackType: 'teclado' },
  pad: { name: 'Sintetizador pad', osc: { voices: [[-14, 'triangle'], [14, 'sawtooth'], [-1200, 'sine']], attack: 0.7, release: 1.2, cutoff: 1500, vibrato: [0.4, 9], gain: 0.15 }, trackType: 'teclado' },
  brass: { name: 'Metais sintéticos', osc: { voices: [[-5, 'sawtooth'], [5, 'sawtooth']], attack: 0.04, release: 0.14, cutoff: 600, env: 3200, q: 1.5, gain: 0.15 }, trackType: 'instrumento' },
  marimba: { name: 'Marimba', buffer: mallet, release: 0.3, trackType: 'instrumento' },
};

/** Toca uma nota e devolve { release(quando) }. */
export function playNote(ctx, dest, id, midi, velocity = 0.8, at = ctx.currentTime) {
  const ins = INSTRUMENTS[id] || INSTRUMENTS.piano;
  const amp = ctx.createGain(), nodes = [amp], sources = [];
  amp.connect(dest);
  const level = 0.25 + 0.75 * velocity * velocity;
  let rel = ins.release || 0.15;
  if (ins.buffer) {
    const src = ctx.createBufferSource();
    src.buffer = cached(`${id}:${midi}:${ctx.sampleRate}`, () => ins.buffer(ctx.sampleRate, midi));
    const tone = ctx.createBiquadFilter(); tone.type = 'lowpass'; tone.frequency.value = 1200 + velocity * 12000; tone.Q.value = -3;
    src.connect(tone); tone.connect(amp); nodes.push(tone); sources.push(src);
    amp.gain.setValueAtTime(level * 0.7, at);
    src.start(at);
  } else if (ins.fm) {
    const car = ctx.createOscillator(), mod = ctx.createOscillator(), depth = ctx.createGain(), bell = ctx.createOscillator(), bg = ctx.createGain();
    const f = midiHz(midi);
    car.frequency.value = f; mod.frequency.value = f; bell.frequency.value = f * 14;
    depth.gain.setValueAtTime(f * (0.5 + velocity * 2), at); depth.gain.setTargetAtTime(f * 0.15, at, 0.35);
    bg.gain.setValueAtTime(0.05 * velocity, at); bg.gain.setTargetAtTime(0, at, 0.05);
    mod.connect(depth); depth.connect(car.frequency); bell.connect(bg); bg.connect(amp); car.connect(amp);
    amp.gain.setValueAtTime(0, at); amp.gain.linearRampToValueAtTime(level * 0.42, at + 0.004); amp.gain.setTargetAtTime(0.0001, at + 0.005, 1.4);
    for (const o of [car, mod, bell]) { o.start(at); sources.push(o); }
    nodes.push(depth, bg);
  } else {
    const p = ins.osc, filter = ctx.createBiquadFilter();
    filter.type = 'lowpass'; filter.Q.value = p.q || 0.5; filter.frequency.setValueAtTime(p.cutoff, at);
    if (p.env) { filter.frequency.linearRampToValueAtTime(p.cutoff + p.env * velocity, at + p.attack + 0.03); filter.frequency.setTargetAtTime(p.cutoff + p.env * 0.3, at + p.attack + 0.04, 0.2); }
    filter.connect(amp); nodes.push(filter);
    let vib = null;
    if (p.vibrato) { const l = ctx.createOscillator(), d = ctx.createGain(); l.frequency.value = p.vibrato[0]; d.gain.value = p.vibrato[1]; l.connect(d); l.start(at); sources.push(l); nodes.push(d); vib = d; }
    for (const [cents, type] of p.voices) {
      const o = ctx.createOscillator();
      if (type === 'wave') o.setPeriodicWave(ctx.createPeriodicWave(new Float32Array(p.partials.length), Float32Array.from(p.partials)));
      else o.type = type;
      o.frequency.value = midiHz(midi); o.detune.value = cents; vib?.connect(o.detune); o.connect(filter); o.start(at); sources.push(o);
    }
    amp.gain.setValueAtTime(0, at); amp.gain.linearRampToValueAtTime(level * p.gain * 2, at + p.attack);
    rel = p.release;
  }
  let released = false, ended = 0;
  for (const s of sources) s.onended = () => { if (++ended === sources.length) nodes.forEach((n) => n.disconnect()); };
  return {
    release(t = ctx.currentTime) {
      if (released) return; released = true;
      t = Math.max(t, at + 0.02);
      amp.gain.cancelAndHoldAtTime ? amp.gain.cancelAndHoldAtTime(t) : amp.gain.cancelScheduledValues(t);
      amp.gain.setTargetAtTime(0, t, rel / 3);
      for (const s of sources) s.stop(t + rel * 2.5 + 0.02);
    },
  };
}

/* ---------- Bateria e efeitos ---------- */
function noiseGen(n, seed) { const r = rng(seed), o = new Float32Array(n); for (let i = 0; i < n; i++) o[i] = r(); return o; }
function filt(x, sr, type, f, q = 0.707) {
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  const out = new Float32Array(x.length), fn = typeof f === 'function' ? f : () => f;
  let b0, b1, b2, a1, a2;
  for (let i = 0; i < x.length; i++) {
    if (i % 32 === 0) {
      const w = (2 * Math.PI * Math.min(sr * 0.45, fn(i / sr))) / sr, al = Math.sin(w) / (2 * q), c = Math.cos(w), a0 = 1 + al;
      if (type === 'hp') { b0 = (1 + c) / 2; b1 = -(1 + c); b2 = b0; } else if (type === 'lp') { b0 = (1 - c) / 2; b1 = 1 - c; b2 = b0; } else { b0 = al; b1 = 0; b2 = -al; }
      b0 /= a0; b1 /= a0; b2 /= a0; a1 = (-2 * c) / a0; a2 = (1 - al) / a0;
    }
    const y = b0 * x[i] + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
    x2 = x1; x1 = x[i]; y2 = y1; y1 = y; out[i] = y;
  }
  return out;
}
function gen(sr, dur, fn) { const o = new Float32Array(Math.round(sr * dur)); for (let i = 0; i < o.length; i++) o[i] = fn(i / sr, i); return o; }
function sweep(sr, dur, f0, f1, rate, decay) { let ph = 0; return gen(sr, dur, (t) => { ph += (2 * Math.PI * (f1 + (f0 - f1) * Math.exp(-t * rate))) / sr; return Math.sin(ph) * Math.exp(-t * decay); }); }
const mixd = (...parts) => { const o = new Float32Array(Math.max(...parts.map((p) => p[0].length))); for (const [d, g] of parts) for (let i = 0; i < d.length; i++) o[i] += d[i] * g; return o; };
const envd = (x, sr, decay, attack = 0.001) => { for (let i = 0; i < x.length; i++) x[i] *= Math.exp((-decay * i) / sr) * Math.min(1, i / (sr * attack)); return x; };
const metal = (sr, dur, base) => { const fs = [1, 1.342, 1.2312, 1.6532, 1.9523, 2.1523].map((r) => r * base); return gen(sr, dur, (t) => fs.reduce((s, f) => s + (((t * f) % 1) < 0.5 ? 1 : -1), 0) / 6); };
function vowel(sr, dur, f0, formants) {
  const src = gen(sr, dur, (t) => { const f = f0 * (1 + 0.015 * Math.sin(34 * t)) * (1 - 0.12 * t); return ((t * f) % 1) * 2 - 1; });
  return envd(mixd(...formants.map(([f, g]) => [filt(src, sr, 'bp', f, 9), g])), sr, 4.5, 0.025);
}

export const DRUMS = {
  kick: ['Bumbo', (sr) => mixd([sweep(sr, 0.5, 160, 46, 28, 7), 1], [envd(noiseGen(sr * 0.02, 3), sr, 300), 0.25])],
  snare: ['Caixa', (sr) => mixd([envd(filt(noiseGen(sr * 0.35, 5), sr, 'hp', 1400), sr, 16), 0.9], [sweep(sr, 0.25, 260, 175, 30, 18), 0.7])],
  clap: ['Palmas', (sr) => { const x = filt(noiseGen(sr * 0.35, 9), sr, 'bp', 1300, 1.1); return gen(sr, 0.35, (t, i) => x[i] * (t < 0.036 ? Math.exp(-(t % 0.012) * 260) : Math.exp(-(t - 0.036) * 16))); }],
  hat: ['Chimbal fechado', (sr) => envd(filt(mixd([metal(sr, 0.09, 410), 0.6], [noiseGen(Math.round(sr * 0.09), 11), 0.7]), sr, 'hp', 7500), sr, 55)],
  openhat: ['Chimbal aberto', (sr) => envd(filt(mixd([metal(sr, 0.6, 410), 0.7], [noiseGen(Math.round(sr * 0.6), 12), 0.5]), sr, 'hp', 6800), sr, 6.5)],
  crash: ['Prato de ataque', (sr) => envd(filt(mixd([metal(sr, 2.4, 330), 0.5], [noiseGen(Math.round(sr * 2.4), 13), 0.8]), sr, 'hp', 3800), sr, 2.1, 0.003)],
  ride: ['Prato de condução', (sr) => mixd([envd(filt(metal(sr, 1.4, 520), sr, 'hp', 5000), sr, 3.2), 0.6], [envd(gen(sr, 1.4, (t) => Math.sin(2 * Math.PI * 3120 * t)), sr, 5), 0.18])],
  tomhi: ['Tom agudo', (sr) => mixd([sweep(sr, 0.45, 300, 195, 16, 9), 1], [envd(noiseGen(Math.round(sr * 0.04), 15), sr, 120), 0.2])],
  tommid: ['Tom médio', (sr) => mixd([sweep(sr, 0.55, 220, 140, 14, 7.5), 1], [envd(noiseGen(Math.round(sr * 0.04), 16), sr, 120), 0.2])],
  tomlo: ['Surdo', (sr) => mixd([sweep(sr, 0.75, 150, 90, 12, 5.5), 1], [envd(noiseGen(Math.round(sr * 0.04), 17), sr, 110), 0.2])],
  rim: ['Aro', (sr) => mixd([envd(gen(sr, 0.08, (t) => Math.sin(2 * Math.PI * 1720 * t)), sr, 80), 0.8], [envd(filt(noiseGen(Math.round(sr * 0.03), 19), sr, 'hp', 3000), sr, 160), 0.5])],
  shaker: ['Chocalho', (sr) => { const x = filt(noiseGen(Math.round(sr * 0.14), 21), sr, 'bp', 6200, 1.4); return gen(sr, 0.14, (t, i) => x[i] * Math.sin((Math.PI * t) / 0.14) ** 2); }],
  cowbell: ['Agogô', (sr) => envd(filt(gen(sr, 0.4, (t) => (((t * 560) % 1) < 0.5 ? 1 : -1) + (((t * 845) % 1) < 0.5 ? 1 : -1)), sr, 'bp', 900, 1.6), sr, 11)],
  conga: ['Conga', (sr) => mixd([sweep(sr, 0.35, 310, 225, 40, 11), 1], [envd(filt(noiseGen(Math.round(sr * 0.03), 23), sr, 'bp', 1800, 2), sr, 140), 0.5])],
  impact: ['Impacto', (sr) => mixd([sweep(sr, 2.2, 95, 30, 5, 2.2), 1], [envd(filt(noiseGen(Math.round(sr * 2.2), 25), sr, 'lp', (t) => 200 + 5000 * Math.exp(-t * 6)), sr, 2.6), 0.9])],
  riser: ['Transição subindo', (sr) => { const x = filt(noiseGen(Math.round(sr * 2), 27), sr, 'bp', (t) => 300 * Math.pow(30, t / 2), 2.2); return gen(sr, 2, (t, i) => x[i] * (t / 2) ** 2); }],
  down: ['Transição descendo', (sr) => envd(filt(noiseGen(Math.round(sr * 1.6), 29), sr, 'bp', (t) => 7000 * Math.pow(0.04, t / 1.6), 2.2), sr, 1.4, 0.02)],
  laser: ['Laser', (sr) => sweep(sr, 0.45, 2600, 120, 9, 6)],
  voxa: ['Voz “á”', (sr) => vowel(sr, 0.55, 132, [[760, 1], [1220, 0.7], [2600, 0.35]])],
  voxe: ['Voz “ei”', (sr) => vowel(sr, 0.5, 186, [[480, 1], [2050, 0.75], [2900, 0.35]])],
};

export const drumBuffer = (sr, id) => cached(`drum:${id}:${sr}`, () => toBuffer(sr, (DRUMS[id] || DRUMS.kick)[1](sr), 0.85));

export function playBuffer(ctx, dest, buffer, at, { velocity = 0.85, gainDb = 0, pitch = 0 } = {}) {
  const src = ctx.createBufferSource(), g = ctx.createGain();
  src.buffer = buffer; src.playbackRate.value = Math.pow(2, pitch / 12);
  g.gain.value = (0.15 + 0.85 * velocity * velocity) * Math.pow(10, gainDb / 20);
  src.connect(g); g.connect(dest); src.start(at);
  src.onended = () => { src.disconnect(); g.disconnect(); };
  return { src, g, stop(t) { g.gain.setTargetAtTime(0, t, 0.012); src.stop(t + 0.08); } };
}
