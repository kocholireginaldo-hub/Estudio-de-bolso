// Estado do projeto: modelo, histórico (desfazer/refazer), salvamento automático e eventos.
import { projects, media, uid, kv } from './storage.js';
import { newEffect, sanitize, EFFECTS } from './effects.js';
import { clamp } from './dsp.js';

export const SCHEMA = 1;

export const TRACK_TYPES = {
  voz: ['Voz', '#f2d45c'], microfone: ['Microfone', '#f2d45c'], locucao: ['Locução', '#ffb04a'], pregacao: ['Pregação', '#e9c46a'], coral: ['Coral', '#f7a1c4'],
  violao: ['Violão', '#8fe388'], guitarra: ['Guitarra', '#5fd4a2'], baixo: ['Baixo', '#7fa8ff'], bateria: ['Bateria', '#ff8a70'], piano: ['Piano', '#c9a7ff'],
  teclado: ['Teclado', '#b49bff'], playback: ['Playback', '#5ccfe6'], instrumento: ['Instrumentos', '#a6d86a'], efeitos: ['Efeitos', '#ff9ad5'],
  importado: ['Áudio importado', '#9fd8e0'], outro: ['Outros', '#d5d9df'],
};

export const events = new EventTarget();
export const emit = (type, detail) => events.dispatchEvent(new CustomEvent(type, { detail }));
export const on = (type, fn) => { const h = (e) => fn(e.detail); events.addEventListener(type, h); return () => events.removeEventListener(type, h); };

export const store = { project: null, undo: [], redo: [], dirty: false, selection: { trackId: null, regionId: null }, saveState: 'salvo' };

export function newProject(name = 'Novo projeto') {
  const now = Date.now();
  return {
    id: uid('p'), schema: SCHEMA, name, createdAt: now, updatedAt: now, bpm: 100, beatsPerBar: 4, metronome: false,
    loop: { on: false, start: 0, end: 8 }, punch: { on: false, in: 0, out: 4 },
    tracks: [], master: { volume: 0, effects: [] },
    buses: { reverb: { level: 0, params: { decay: 2.2, predelay: 24, damping: 0.5, mix: 1 } }, delay: { level: 0, params: { time: 375, feedback: 0.35, tone: 4500, mix: 1 } } },
    mixSnapshots: [], aiHistory: [], beat: null, notes: '',
  };
}

export function newTrack(type = 'voz', name) {
  const [label, color] = TRACK_TYPES[type] || TRACK_TYPES.outro;
  const n = store.project ? store.project.tracks.filter((t) => t.type === type).length + 1 : 1;
  return {
    id: uid('t'), name: name || `${label} ${n}`, type, subtype: '', color, gain: 0, volume: 0, pan: 0, mute: false, solo: false, armed: false,
    input: 0, sends: { reverb: -60, delay: -60 }, effects: [], regions: [], automation: [], frozen: null,
  };
}

export const newRegion = (mediaId, start, duration, extra = {}) => ({ id: uid('r'), mediaId, start, offset: 0, duration, gain: 0, fadeIn: 0.004, fadeOut: 0.004, name: '', ...extra });

const num = (v, d, a, b) => (Number.isFinite(v) ? clamp(v, a, b) : d);
const str = (v, d, n = 120) => (typeof v === 'string' ? v.slice(0, n) : d);

/** Valida e completa um projeto vindo do disco ou de um arquivo importado. */
export function normalizeProject(raw) {
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.tracks)) throw new Error('Os dados do projeto são inválidos.');
  if (raw.schema > SCHEMA) throw new Error('Este projeto foi criado em uma versão mais nova do aplicativo.');
  const base = newProject();
  const fx = (list) => (Array.isArray(list) ? list.filter((e) => e && EFFECTS[e.type]).map((e) => ({ id: str(e.id, uid('fx'), 40), type: e.type, enabled: e.enabled !== false, params: sanitize(e.type, e.params), ...(e.alt ? { alt: sanitize(e.type, e.alt), slot: e.slot === 'B' ? 'B' : 'A' } : {}) })) : []);
  const region = (r) => ({ id: str(r.id, uid('r'), 40), mediaId: str(r.mediaId, '', 60), start: num(r.start, 0, 0, 86400), offset: num(r.offset, 0, 0, 86400), duration: num(r.duration, 0.1, 0.001, 86400), gain: num(r.gain, 0, -60, 36), fadeIn: num(r.fadeIn, 0, 0, 3600), fadeOut: num(r.fadeOut, 0, 0, 3600), name: str(r.name, '') });
  return {
    ...base, ...raw, schema: SCHEMA, name: str(raw.name, 'Projeto'), bpm: num(raw.bpm, 100, 30, 300), beatsPerBar: num(raw.beatsPerBar, 4, 1, 12),
    loop: { ...base.loop, ...raw.loop }, punch: { ...base.punch, ...raw.punch },
    master: { volume: num(raw.master?.volume, 0, -60, 12), effects: fx(raw.master?.effects) },
    buses: { reverb: { ...base.buses.reverb, ...raw.buses?.reverb }, delay: { ...base.buses.delay, ...raw.buses?.delay } },
    tracks: raw.tracks.map((t) => {
      const type = TRACK_TYPES[t.type] ? t.type : 'outro';
      return {
        ...newTrack(type), ...t, type, name: str(t.name, 'Faixa', 60), color: /^#[0-9a-f]{6}$/i.test(t.color) ? t.color : TRACK_TYPES[type][1],
        gain: num(t.gain, 0, -24, 36), volume: num(t.volume, 0, -60, 12), pan: num(t.pan, 0, -1, 1),
        sends: { reverb: num(t.sends?.reverb, -60, -60, 6), delay: num(t.sends?.delay, -60, -60, 6) },
        effects: fx(t.effects), regions: (t.regions || []).map(region),
        automation: (t.automation || []).filter((a) => Number.isFinite(a.t) && Number.isFinite(a.db)).map((a) => ({ t: a.t, db: clamp(a.db, -60, 12) })),
        frozen: t.frozen ? { mediaId: str(t.frozen.mediaId, '', 60), regions: (t.frozen.regions || []).map(region), effects: fx(t.frozen.effects), gain: num(t.frozen.gain, 0, -24, 36) } : null,
      };
    }),
    mixSnapshots: Array.isArray(raw.mixSnapshots) ? raw.mixSnapshots : [], aiHistory: Array.isArray(raw.aiHistory) ? raw.aiHistory : [],
  };
}

export const projectDuration = (p = store.project) => Math.max(0, ...(p?.tracks.flatMap((t) => t.regions.map((r) => r.start + r.duration)) || [0]));
export const trackById = (id, p = store.project) => p?.tracks.find((t) => t.id === id);
export function findRegion(id, p = store.project) {
  for (const t of p?.tracks || []) { const r = t.regions.find((x) => x.id === id); if (r) return { track: t, region: r }; }
  return null;
}

/* ---------- Histórico e salvamento ---------- */
const LIMIT = 80;
let saveTimer = 0, gestureKey = null, gestureAt = 0, lastVersion = 0, saving = Promise.resolve();
const snap = () => JSON.stringify(store.project);

/**
 * Aplica uma alteração reversível. `key` agrupa gestos contínuos (arrastar um fader)
 * em um único passo de desfazer.
 */
export function commit(label, mutate, { key = null, history = true, kind = 'mix' } = {}) {
  if (!store.project) return;
  const now = performance.now();
  const merge = key && key === gestureKey && now - gestureAt < 900;
  if (history && !merge) {
    store.undo.push({ label, kind, data: snap() });
    if (store.undo.length > LIMIT) store.undo.shift();
    store.redo = [];
  }
  gestureKey = key; gestureAt = now;
  mutate(store.project);
  store.project.updatedAt = Date.now();
  scheduleSave();
  emit('change', { kind, label });
}

function travel(from, to) {
  const step = from.pop();
  if (!step) return null;
  to.push({ label: step.label, kind: step.kind, data: snap() });
  const now = store.project;
  store.project = JSON.parse(step.data);
  store.project.beat ??= now.beat;
  if (step.kind !== 'history') {
    // O que se ajusta fora do histórico (roteiro de voz, repetição, punch, andamento) não volta junto.
    for (const k of ['loop', 'punch', 'metronome', 'beatsPerBar']) store.project[k] = now[k];
    if (step.kind !== 'beat') store.project.bpm = now.bpm;
    if (step.kind !== 'voice' && now.voiceScript) store.project.voiceScript = now.voiceScript;
  }
  store.project.updatedAt = Date.now();
  gestureKey = null; scheduleSave();
  emit('change', { kind: 'history', label: step.label });
  return step.label;
}
export const undo = () => travel(store.undo, store.redo);
export const redo = () => travel(store.redo, store.undo);

/** Esquece o desfazer que ainda aponte para áudios apagados do aparelho. */
export function forgetHistory(mediaIds) {
  if (![...store.undo, ...store.redo].some((s) => mediaIds.some((id) => s.data.includes(id)))) return;
  store.undo = []; store.redo = [];
  emit('change', { kind: 'history', label: '' });
}

function scheduleSave() {
  store.dirty = true; store.saveState = 'pendente'; emit('save', store.saveState);
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveNow, 700);
}

export function saveNow() {
  clearTimeout(saveTimer);
  const p = store.project;
  if (!p || !store.dirty) return saving;
  store.dirty = false;
  const copy = structuredClone(p);
  saving = saving.then(async () => {
    await projects.save(copy);
    if (Date.now() - lastVersion > 5 * 60000) { lastVersion = Date.now(); await projects.addVersion(copy, 'Versão automática', true); }
    store.saveState = store.dirty ? 'pendente' : 'salvo'; emit('save', store.saveState);
  }).catch((e) => { store.dirty = true; store.saveState = 'erro'; emit('save', store.saveState); emit('error', e); });
  return saving;
}

export async function openProject(id) {
  await saveNow();
  const raw = await projects.get(id);
  if (!raw) throw new Error('Projeto não encontrado.');
  setProject(normalizeProject(raw));
  return store.project;
}

export function setProject(p) {
  store.project = p; store.undo = []; store.redo = []; store.dirty = false; store.saveState = 'salvo';
  store.selection = { trackId: p?.tracks[0]?.id || null, regionId: null };
  lastVersion = Date.now();
  if (p) kv.set('lastProject', p.id);
  emit('project', p); emit('save', 'salvo');
}

export async function createProject(name) {
  await saveNow();
  const p = newProject(name);
  await projects.save(p);
  setProject(p);
  return p;
}

export async function restoreVersion(version) {
  await projects.addVersion(store.project, 'Antes de restaurar', false);
  commit('Restaurar versão', () => { store.project = { ...normalizeProject(structuredClone(version.data)), id: store.project.id }; }, { kind: 'history' });
}

/* ---------- Operações de faixas e regiões ---------- */
export function addTrack(type, name) {
  const t = newTrack(type, name);
  commit('Nova faixa', (p) => p.tracks.push(t), { kind: 'structure' });
  store.selection = { trackId: t.id, regionId: null }; emit('selection');
  return t;
}
export const removeTrack = (id) => commit('Remover faixa', (p) => { p.tracks = p.tracks.filter((t) => t.id !== id); }, { kind: 'structure' });
export function duplicateTrack(id) {
  commit('Duplicar faixa', (p) => {
    const i = p.tracks.findIndex((t) => t.id === id);
    if (i < 0) return;
    const c = structuredClone(p.tracks[i]);
    c.id = uid('t'); c.name += ' (cópia)'; c.armed = false;
    c.regions.forEach((r) => (r.id = uid('r'))); c.effects.forEach((e) => (e.id = newEffect(e.type).id));
    p.tracks.splice(i + 1, 0, c);
  }, { kind: 'structure' });
}
export const moveTrack = (id, delta) => commit('Reorganizar faixas', (p) => {
  const i = p.tracks.findIndex((t) => t.id === id), j = clamp(i + delta, 0, p.tracks.length - 1);
  if (i >= 0 && i !== j) p.tracks.splice(j, 0, p.tracks.splice(i, 1)[0]);
}, { kind: 'structure' });

/** Remove o intervalo [a, b] das regiões de uma faixa, sem tocar no áudio original. */
export function carve(track, a, b, keepId = null) {
  const out = [];
  for (const r of track.regions) {
    const end = r.start + r.duration;
    if (r.id === keepId || end <= a + 1e-6 || r.start >= b - 1e-6) { out.push(r); continue; }
    if (r.start < a - 1e-6) out.push({ ...r, duration: a - r.start, fadeOut: Math.min(0.01, a - r.start) });
    if (end > b + 1e-6) out.push({ ...r, id: r.start < a ? uid('r') : r.id, start: b, offset: r.offset + (b - r.start), duration: end - b, fadeIn: Math.min(0.01, end - b) });
  }
  track.regions = out.sort((x, y) => x.start - y.start);
}

/** Cria uma faixa com um áudio da biblioteca. */
export async function addMediaToProject(mediaId, { start = 0, trackId = null, type = 'importado', name } = {}) {
  const m = await media.get(mediaId);
  if (!m) throw new Error('Áudio não encontrado.');
  let t = trackId && trackById(trackId);
  const region = newRegion(m.id, start, m.duration, { name: m.name });
  if (t) commit('Inserir áudio', (p) => { const tr = trackById(t.id, p); carve(tr, start, start + m.duration); tr.regions.push(region); tr.regions.sort((a, b) => a.start - b.start); }, { kind: 'structure' });
  else {
    t = newTrack(type, name || m.name.slice(0, 40));
    t.regions.push(region);
    commit('Inserir áudio', (p) => p.tracks.push(t), { kind: 'structure' });
  }
  store.selection = { trackId: t.id, regionId: region.id }; emit('selection');
  return t;
}
