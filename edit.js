// Operações de edição não destrutiva. Tudo altera só o projeto; novos áudios são criados à parte.
import { store, commit, trackById, newRegion, carve } from './store.js';
import { media, uid } from './storage.js';
import { render, processBuffer } from './engine.js';
import { channelsOf, runJob } from './jobs.js';
import { dbToGain, gainToDb, duckingPoints } from './dsp.js';

let clipboard = null;
export const hasClipboard = () => !!clipboard;
/** Evita colar um trecho cujo áudio acabou de ser apagado. */
export const dropClipboard = (mediaIds) => { if (clipboard?.parts.some((r) => mediaIds.includes(r.mediaId))) clipboard = null; };
const need = (trackId) => { const t = trackById(trackId); if (!t) throw new Error('Selecione uma faixa.'); if (t.frozen) throw new Error('Faixa congelada: descongele para editar.'); return t; };
const overlap = (r, a, b) => r.start < b - 1e-6 && r.start + r.duration > a + 1e-6;

function splitTrack(t, at) {
  const r = t.regions.find((x) => at > x.start + 0.002 && at < x.start + x.duration - 0.002);
  if (!r) return false;
  const left = at - r.start;
  const right = { ...r, id: uid('r'), start: at, offset: r.offset + left, duration: r.duration - left, fadeIn: 0.003, fadeOut: Math.min(r.fadeOut, r.duration - left) };
  Object.assign(r, { duration: left, fadeOut: 0.003, fadeIn: Math.min(r.fadeIn, left) });
  t.regions.splice(t.regions.indexOf(r) + 1, 0, right);
  return true;
}

export function split(trackId, at) {
  const t = need(trackId);
  if (!t.regions.some((x) => at > x.start + 0.002 && at < x.start + x.duration - 0.002)) throw new Error('Posicione o cursor dentro de um trecho de áudio para dividir.');
  commit('Dividir', () => splitTrack(trackById(trackId), at), { kind: 'structure' });
}

export function copyRange(trackId, a, b) {
  const t = need(trackId);
  const parts = t.regions.filter((r) => overlap(r, a, b)).map((r) => {
    const s = Math.max(a, r.start), e = Math.min(b, r.start + r.duration);
    return { ...r, start: s - a, offset: r.offset + (s - r.start), duration: e - s };
  });
  if (!parts.length) throw new Error('Não há áudio na seleção.');
  clipboard = { duration: b - a, parts: structuredClone(parts) };
}

/** ripple = true fecha o espaço deixado pelo trecho removido. */
export function deleteRange(trackId, a, b, { ripple = false, label = 'Apagar trecho' } = {}) {
  need(trackId);
  commit(label, (p) => {
    const t = trackById(trackId, p);
    carve(t, a, b);
    if (ripple) for (const r of t.regions) if (r.start >= b - 1e-6) r.start = Math.max(0, r.start - (b - a));
  }, { kind: 'structure' });
}
export function cutRange(trackId, a, b, ripple = false) { copyRange(trackId, a, b); deleteRange(trackId, a, b, { ripple, label: 'Recortar' }); }

export function paste(trackId, at) {
  need(trackId);
  if (!clipboard) throw new Error('A área de transferência está vazia.');
  commit('Colar', (p) => {
    const t = trackById(trackId, p);
    carve(t, at, at + clipboard.duration);
    for (const r of clipboard.parts) t.regions.push({ ...structuredClone(r), id: uid('r'), start: at + r.start });
    t.regions.sort((x, y) => x.start - y.start);
  }, { kind: 'structure' });
  return at + clipboard.duration;
}

export function trimTo(trackId, a, b) {
  need(trackId);
  commit('Manter só a seleção', (p) => { const t = trackById(trackId, p); carve(t, 0, a); carve(t, b, 1e7); }, { kind: 'structure' });
}

function inside(trackId, a, b, label, fn) {
  const t = need(trackId);
  if (!t.regions.some((r) => overlap(r, a, b))) throw new Error('Não há áudio na seleção.');
  commit(label, (p) => {
    const tr = trackById(trackId, p);
    splitTrack(tr, a); splitTrack(tr, b);
    fn(tr.regions.filter((r) => r.start >= a - 0.003 && r.start + r.duration <= b + 0.003));
  }, { kind: 'structure' });
}
export const fadeIn = (id, a, b) => inside(id, a, b, 'Fade in', (rs) => { if (rs[0]) rs[0].fadeIn = rs[0].duration; });
export const fadeOut = (id, a, b) => inside(id, a, b, 'Fade out', (rs) => { const r = rs[rs.length - 1]; if (r) r.fadeOut = r.duration; });
export const gainRange = (id, a, b, db) => inside(id, a, b, 'Ajustar volume do trecho', (rs) => rs.forEach((r) => (r.gain = Math.max(-60, Math.min(36, r.gain + db)))));

/** Normaliza pelo pico real das amostras, registrando apenas o ganho no projeto. */
export async function normalizeRange(trackId, a, b, targetDb = -1) {
  const t = need(trackId);
  let peak = 0;
  for (const r of t.regions.filter((x) => overlap(x, a, b))) {
    const buf = await media.buffer(r.mediaId), g = dbToGain(r.gain), sr = buf.sampleRate;
    const s = Math.floor((r.offset + Math.max(0, a - r.start)) * sr), e = Math.min(buf.length, Math.ceil((r.offset + Math.min(r.duration, b - r.start)) * sr));
    for (const c of channelsOf(buf)) for (let i = s; i < e; i++) peak = Math.max(peak, Math.abs(c[i]) * g);
  }
  if (peak < 1e-5) throw new Error('O trecho está em silêncio.');
  const delta = targetDb - gainToDb(peak);
  gainRange(trackId, a, b, delta);
  return delta;
}

/** Áudio "seco" do intervalo (cortes, ganhos e fades das regiões; sem efeitos da faixa). */
async function renderDry(trackId, a, b) {
  const p = structuredClone(store.project);
  const t = trackById(trackId, p);
  t.effects = []; t.gain = 0;
  const first = t.regions.find((r) => overlap(r, a, b));
  if (!first) throw new Error('Não há áudio na seleção.');
  const rate = (await media.get(first.mediaId)).sampleRate;
  p.tracks = [t];
  return render(p, { sampleRate: rate, start: a, end: b, tracks: [t.id], master: false, channelsOnly: true });
}

async function replaceRange(trackId, a, channels, sampleRate, name, label) {
  const m = await media.createPcm({ name, channels, sampleRate, category: 'Gravações', origin: 'edit' });
  commit(label, (p) => {
    const t = trackById(trackId, p);
    carve(t, a, a + m.duration);
    t.regions.push(newRegion(m.id, a, m.duration, { name }));
    t.regions.sort((x, y) => x.start - y.start);
  }, { kind: 'structure' });
  return m;
}

export async function merge(trackId, a, b) {
  const t = need(trackId);
  const buf = await renderDry(trackId, a, b);
  return replaceRange(trackId, a, channelsOf(buf), buf.sampleRate, `${t.name} (mesclado)`, 'Mesclar trechos');
}

/** Aplica efeitos/processos a um trecho gerando um novo áudio; o original continua na biblioteca. */
export async function processRange(trackId, a, b, { effects = [], shift = null, denoise = null, label = 'Processar trecho' }) {
  const t = need(trackId);
  const dry = await renderDry(trackId, a, b);
  const sr = dry.sampleRate;
  let channels = channelsOf(dry).map((c) => c.slice());
  if (denoise) channels = await runJob('denoise', { channels, sampleRate: sr, options: denoise });
  if (shift) channels = await runJob('shift', { channels, sampleRate: sr, options: shift });
  if (effects.length) {
    const buf = new AudioBuffer({ numberOfChannels: 2, length: channels[0].length, sampleRate: sr });
    channels.forEach((c, i) => buf.copyToChannel(c, i));
    const ambient = effects.some((e) => ['reverb', 'delay', 'echo'].includes(e.type));
    const nextStart = Math.min(...t.regions.map((r) => r.start).filter((s) => s >= b - 0.001), Infinity);
    channels = await processBuffer(buf, effects, { tail: ambient ? Math.min(2.5, nextStart - b) : 0 });
  }
  return replaceRange(trackId, a, channels, sr, `${t.name} — ${label}`, label);
}

export async function freeze(trackId) {
  const t = need(trackId);
  if (!t.regions.length) throw new Error('A faixa não tem áudio para congelar.');
  const p = structuredClone(store.project);
  const end = Math.max(...t.regions.map((r) => r.start + r.duration));
  const ambient = t.effects.some((e) => e.enabled && ['reverb', 'delay', 'echo'].includes(e.type));
  const buf = await render(p, { tracks: [t.id], master: false, channelsOnly: true, end: end + (ambient ? 3 : 0) });
  const m = await media.createPcm({ name: `${t.name} (congelada)`, channels: channelsOf(buf), sampleRate: buf.sampleRate, category: 'Gravações', origin: 'freeze' });
  commit('Congelar faixa', (pr) => {
    const tr = trackById(trackId, pr);
    tr.frozen = { mediaId: m.id, regions: tr.regions, effects: tr.effects, gain: tr.gain };
    tr.regions = [newRegion(m.id, 0, m.duration, { name: m.name, fadeIn: 0, fadeOut: 0 })];
    tr.effects = []; tr.gain = 0;
  }, { kind: 'structure' });
}
export function unfreeze(trackId) {
  commit('Descongelar faixa', (p) => {
    const t = trackById(trackId, p);
    if (!t?.frozen) return;
    Object.assign(t, { regions: t.frozen.regions, effects: t.frozen.effects, gain: t.frozen.gain, frozen: null });
  }, { kind: 'structure' });
}

/** Abaixa a faixa de fundo automaticamente quando a voz fala. */
export async function duck(musicId, voiceId, options) {
  const p = structuredClone(store.project), voice = trackById(voiceId, p);
  if (!voice?.regions.length) throw new Error('A faixa de voz está vazia.');
  const buf = await render(p, { sampleRate: 48000, tracks: [voiceId], master: false, channelsOnly: true, tail: 0 });
  const points = duckingPoints(channelsOf(buf), buf.sampleRate, options);
  if (!points.length) throw new Error('Nenhuma fala foi detectada na faixa de voz.');
  commit('Abaixar fundo sob a voz', (pr) => (trackById(musicId, pr).automation = points), { kind: 'structure' });
  return points.length / 4;
}
