// Modelo do sequenciador: padrões, tempos com swing e renderização.
import { DRUMS, drumBuffer, playBuffer } from './synth.js';
import { media } from './storage.js';

export const PATTERNS = ['A', 'B', 'C', 'D'];
const DEFAULT_PADS = ['kick', 'snare', 'hat', 'openhat', 'clap', 'rim', 'tomhi', 'tomlo', 'crash', 'ride', 'shaker', 'cowbell', 'impact', 'riser', 'voxa', 'laser'];

export function defaultBeat() {
  const beat = { steps: 16, swing: 0, volume: -3, current: 'A', song: 'A', repeats: 2, quantize: 1, pads: DEFAULT_PADS.map((sound) => ({ sound, mediaId: null, name: DRUMS[sound][0], gain: 0, pitch: 0 })), patterns: {} };
  for (const p of PATTERNS) beat.patterns[p] = {};
  return beat;
}
export function ensureBeat(raw) {
  const d = defaultBeat();
  if (!raw || !Array.isArray(raw.pads)) return d;
  return { ...d, ...raw, pads: d.pads.map((p, i) => ({ ...p, ...raw.pads[i] })), patterns: { ...d.patterns, ...raw.patterns } };
}

/** Instante (s) de um passo dentro do padrão, com swing nos contratempos. */
export function stepTime(step, bpm, swing, nudge = 0) {
  const dur = 15 / bpm;
  return (step + (step % 2 ? swing * 0.33 : 0) + nudge) * dur;
}

/** Quantiza um instante para a grade (1 = 1/16, 2 = 1/8, 4 = 1/4, 0 = livre). */
export function quantizeHit(seconds, bpm, steps, grid) {
  const pos = seconds / (15 / bpm);
  const g = grid || 1;
  let step = Math.round(pos / g) * g;
  const nudge = grid ? 0 : +(pos - step).toFixed(3);
  step = ((step % steps) + steps) % steps;
  return { step, nudge };
}

export async function padBuffer(ctx, pad) {
  if (pad.mediaId) return media.buffer(pad.mediaId);
  return drumBuffer(ctx.sampleRate, pad.sound);
}

export function hitsOf(beat, patternName) {
  const out = [];
  for (const [pad, data] of Object.entries(beat.patterns[patternName] || {}))
    for (let s = 0; s < beat.steps; s++) if (data.v[s]) out.push({ pad: Number(pad), step: s, velocity: data.v[s], nudge: data.n?.[s] || 0 });
  return out;
}

export async function renderBeat(beat, bpm, { song = beat.song, repeats = beat.repeats, sampleRate = 48000 } = {}) {
  const order = [...song.toUpperCase()].filter((c) => PATTERNS.includes(c));
  if (!order.length) throw new Error('Informe a sequência de padrões, por exemplo AABA.');
  const length = beat.steps * (15 / bpm), total = length * order.length * repeats;
  if (total > 900) throw new Error('A batida passaria de 15 minutos. Reduza as repetições.');
  if (!order.some((p) => hitsOf(beat, p).length)) throw new Error('Os padrões escolhidos estão vazios.');
  const ctx = new OfflineAudioContext(2, Math.ceil((total + 2.5) * sampleRate), sampleRate);
  const out = ctx.createGain(); out.gain.value = Math.pow(10, beat.volume / 20); out.connect(ctx.destination);
  const buffers = new Map();
  const hits = [];
  for (let r = 0; r < repeats; r++) for (let i = 0; i < order.length; i++) {
    const base = (r * order.length + i) * length;
    for (const h of hitsOf(beat, order[i])) hits.push({ ...h, at: Math.max(0, base + stepTime(h.step, bpm, beat.swing, h.nudge)) });
  }
  hits.sort((a, b) => a.at - b.at);
  let openHat = null;
  for (const h of hits) {
    const pad = beat.pads[h.pad];
    if (!buffers.has(h.pad)) buffers.set(h.pad, await padBuffer(ctx, pad));
    if (openHat && !pad.mediaId && pad.sound === 'hat') { openHat.stop(h.at); openHat = null; }
    const v = playBuffer(ctx, out, buffers.get(h.pad), h.at, { velocity: h.velocity, gainDb: pad.gain, pitch: pad.pitch });
    if (!pad.mediaId && pad.sound === 'openhat') openHat = v;
  }
  return { buffer: await ctx.startRendering(), loopSeconds: total };
}
