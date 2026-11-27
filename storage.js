// Armazenamento local (IndexedDB). Áudios originais são imutáveis: nada aqui os reescreve.
import { peaksOf, PEAK_BLOCK, encodeWav } from './dsp.js';

const DB_NAME = 'estudio-bolso', DB_VERSION = 1, CHUNK = 1 << 18;
let dbPromise = null;

export const uid = (p = '') => p + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

function open() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      db.createObjectStore('projects', { keyPath: 'id' });
      db.createObjectStore('versions', { keyPath: 'id' }).createIndex('projectId', 'projectId');
      db.createObjectStore('media', { keyPath: 'id' });
      db.createObjectStore('chunks');
      db.createObjectStore('files');
      db.createObjectStore('kv');
    };
    req.onsuccess = () => { req.result.onversionchange = () => req.result.close(); resolve(req.result); };
    req.onerror = () => { dbPromise = null; reject(new Error('Não foi possível abrir o armazenamento local: ' + req.error?.message)); };
  });
  return dbPromise;
}

const wrap = (req) => new Promise((res, rej) => { req.onsuccess = () => res(req.result); req.onerror = () => rej(req.error); });

async function tx(stores, mode, fn) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const t = db.transaction(stores, mode);
    let result;
    t.oncomplete = () => resolve(result);
    t.onerror = t.onabort = () => {
      const e = t.error;
      reject(new Error(e?.name === 'QuotaExceededError' ? 'Armazenamento cheio. Libere espaço no aparelho ou apague áudios que não usa.' : e?.message || 'Falha no armazenamento.'));
    };
    Promise.resolve(fn(...[].concat(stores).map((s) => t.objectStore(s)))).then((r) => { result = r; });
  });
}

export const db = {
  get: (s, k) => tx(s, 'readonly', (o) => wrap(o.get(k))),
  all: (s) => tx(s, 'readonly', (o) => wrap(o.getAll())),
  put: (s, v, k) => tx(s, 'readwrite', (o) => wrap(o.put(v, k))),
  del: (s, k) => tx(s, 'readwrite', (o) => wrap(o.delete(k))),
};

export const kv = { get: async (k, d = null) => (await db.get('kv', k)) ?? d, set: (k, v) => db.put('kv', v, k), del: (k) => db.del('kv', k) };

export async function sha256(blob) {
  if (!globalThis.crypto?.subtle) return null;
  const d = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer());
  return Array.from(new Uint8Array(d), (b) => b.toString(16).padStart(2, '0')).join('');
}

/* ---------- Mídia ---------- */
const cache = new Map(); // id -> AudioBuffer (LRU)
const CACHE_LIMIT = 450 * 1024 * 1024;
let cacheBytes = 0;
const sizeOf = (b) => b.length * b.numberOfChannels * 4;
function remember(id, buf) {
  if (cache.has(id)) { cacheBytes -= sizeOf(cache.get(id)); cache.delete(id); }
  cache.set(id, buf); cacheBytes += sizeOf(buf);
  for (const [k, v] of cache) { if (cacheBytes <= CACHE_LIMIT || k === id) break; cache.delete(k); cacheBytes -= sizeOf(v); }
}

export const media = {
  decodeRate: 48000,
  cacheInfo: () => ({ items: cache.size, bytes: cacheBytes }),
  list: async () => (await db.all('media')).sort((a, b) => b.createdAt - a.createdAt),
  get: (id) => db.get('media', id),
  async update(id, patch) { const m = await db.get('media', id); if (m) await db.put('media', { ...m, ...patch }); },

  /** Escritor incremental: cada bloco é persistido na hora (gravações sobrevivem a falhas). */
  async writer({ id = uid('m'), name, sampleRate, channels, category = 'Gravações', origin = 'record' }) {
    const meta = { id, name, category, origin, kind: 'pcm', sampleRate, channels, frames: 0, chunks: 0, duration: 0, size: 0, favorite: false, createdAt: Date.now(), incomplete: true, peaks: new Float32Array(0) };
    await db.put('media', meta);
    let pend = [], pendFrames = 0, chain = Promise.resolve(), failed = null;
    const peaks = [];
    let carry = Array.from({ length: channels }, () => new Float32Array(0));
    const join = (parts, len) => { const o = new Float32Array(len); let at = 0; for (const p of parts) { o.set(p, at); at += p.length; } return o; };
    const flush = (final) => {
      if (!pendFrames) return;
      const data = Array.from({ length: channels }, (_, c) => join(pend.map((b) => b[c]), pendFrames));
      pend = []; pendFrames = 0;
      const merged = data.map((d, c) => (carry[c].length ? join([carry[c], d], carry[c].length + d.length) : d));
      const whole = final ? merged[0].length : Math.floor(merged[0].length / PEAK_BLOCK) * PEAK_BLOCK;
      if (whole) peaks.push(peaksOf(merged.map((d) => d.subarray(0, whole))));
      carry = merged.map((d) => d.slice(whole));
      const index = meta.chunks++;
      meta.frames += data[0].length; meta.duration = meta.frames / sampleRate; meta.size = meta.frames * channels * 4;
      const snapshot = { ...meta };
      chain = chain.then(() => tx(['chunks', 'media'], 'readwrite', (ch, md) => { ch.put(data, [id, index]); md.put(snapshot); })).catch((e) => { failed = e; });
    };
    return {
      id, meta,
      get error() { return failed; },
      write(block) { pend.push(block); pendFrames += block[0].length; if (pendFrames >= Math.min(CHUNK, sampleRate)) flush(false); },
      async close() {
        flush(true);
        if (carry[0].length) peaks.push(peaksOf(carry));
        await chain;
        if (failed) throw failed;
        meta.peaks = join(peaks, peaks.reduce((s, p) => s + p.length, 0));
        meta.incomplete = false;
        await db.put('media', meta);
        return meta;
      },
      async abort() { await chain; await media.remove(id); },
    };
  },

  /** Reconstrói uma gravação interrompida a partir dos blocos já salvos. */
  async repair(id) {
    const meta = await db.get('media', id);
    if (!meta) return null;
    meta.incomplete = false;
    if (!meta.frames) { await media.remove(id); return null; }
    await db.put('media', meta);
    const buf = await media.buffer(id);
    meta.peaks = peaksOf(Array.from({ length: buf.numberOfChannels }, (_, c) => buf.getChannelData(c)));
    await db.put('media', meta);
    return meta;
  },

  async createPcm({ name, channels, sampleRate, category = 'Gravações', origin = 'render' }) {
    const w = await media.writer({ name, sampleRate, channels: channels.length, category, origin });
    for (let at = 0; at < channels[0].length; at += CHUNK) w.write(channels.map((c) => c.slice(at, at + CHUNK)));
    return w.close();
  },

  async decode(arrayBuffer) {
    const ctx = new OfflineAudioContext(2, 1, media.decodeRate);
    try { return await ctx.decodeAudioData(arrayBuffer); }
    catch { throw new Error('Formato de áudio não reconhecido ou arquivo danificado.'); }
  },

  /** Importa um arquivo preservando-o byte a byte; o PCM é decodificado sob demanda. */
  async importFile(file, { name, category = 'Arquivos importados', id = uid('m'), origin = 'import' } = {}) {
    if (!file.size) throw new Error('O arquivo está vazio.');
    if (file.size > 600 * 1024 * 1024) throw new Error('Arquivo grande demais para este aparelho (limite de 600 MB).');
    const buf = await media.decode(await file.arrayBuffer());
    const chans = Array.from({ length: buf.numberOfChannels }, (_, c) => buf.getChannelData(c));
    const meta = {
      id, name: name || (file.name || 'Áudio').replace(/\.[^.]+$/, ''), category, origin, kind: 'file', mime: file.type || 'audio/mpeg',
      sampleRate: buf.sampleRate, channels: buf.numberOfChannels, frames: buf.length, duration: buf.duration, size: file.size,
      favorite: false, createdAt: Date.now(), peaks: peaksOf(chans), hash: await sha256(file),
    };
    await tx(['files', 'media'], 'readwrite', (f, m) => { f.put(file.slice(0, file.size, meta.mime), id); m.put(meta); });
    remember(id, buf);
    return meta;
  },

  async buffer(id) {
    const hit = cache.get(id);
    if (hit) { remember(id, hit); return hit; }
    const meta = await db.get('media', id);
    if (!meta) throw new Error('Áudio não encontrado no armazenamento.');
    let buf;
    if (meta.kind === 'file') {
      const blob = await db.get('files', id);
      if (!blob) throw new Error(`O arquivo original de “${meta.name}” está ausente.`);
      buf = await media.decode(await blob.arrayBuffer());
    } else {
      buf = new AudioBuffer({ numberOfChannels: meta.channels, length: Math.max(1, meta.frames), sampleRate: meta.sampleRate });
      let at = 0;
      for (let i = 0; i < meta.chunks; i++) {
        const data = await db.get('chunks', [id, i]);
        if (!data) throw new Error(`A gravação “${meta.name}” está incompleta (bloco ${i + 1} ausente).`);
        for (let c = 0; c < meta.channels; c++) buf.copyToChannel(data[c].subarray(0, Math.max(0, buf.length - at)), c, at);
        at += data[0].length;
      }
    }
    remember(id, buf);
    return buf;
  },

  /** Blob reproduzível/exportável (arquivo original ou WAV 32 bits montado dos blocos). */
  async blob(id) {
    const meta = await db.get('media', id);
    if (meta?.kind === 'file') return db.get('files', id);
    const buf = await media.buffer(id);
    return new Blob([encodeWav(Array.from({ length: buf.numberOfChannels }, (_, c) => buf.getChannelData(c)), buf.sampleRate, 32)], { type: 'audio/wav' });
  },

  async remove(id) {
    await tx(['media', 'files', 'chunks'], 'readwrite', (m, f, c) => { m.delete(id); f.delete(id); c.delete(IDBKeyRange.bound([id, 0], [id, Number.MAX_SAFE_INTEGER])); });
    if (cache.has(id)) { cacheBytes -= sizeOf(cache.get(id)); cache.delete(id); }
  },

  /** Projetos (atuais ou versões) que usam cada mídia. */
  async usage() {
    const map = new Map();
    const scan = (p, name) => {
      const ids = new Set();
      for (const t of p.tracks) { for (const r of t.regions) ids.add(r.mediaId); if (t.frozen) { ids.add(t.frozen.mediaId); for (const r of t.frozen.regions) ids.add(r.mediaId); } }
      for (const pad of p.beat?.pads || []) if (pad.mediaId) ids.add(pad.mediaId);
      for (const i of ids) { if (!map.has(i)) map.set(i, new Set()); map.get(i).add(name); }
    };
    for (const p of await db.all('projects')) scan(p, p.name);
    for (const v of await db.all('versions')) scan(v.data, v.data.name);
    return map;
  },
};

/* ---------- Projetos e versões ---------- */
export const projects = {
  list: async () => (await db.all('projects')).sort((a, b) => b.updatedAt - a.updatedAt),
  get: (id) => db.get('projects', id),
  save: (p) => db.put('projects', p),
  async remove(id) {
    for (const v of await projects.versions(id)) await db.del('versions', v.id);
    await db.del('projects', id);
  },
  versions: (id) => tx('versions', 'readonly', (s) => wrap(s.index('projectId').getAll(id))).then((a) => a.sort((x, y) => y.at - x.at)),
  async addVersion(project, label, auto = false) {
    await db.put('versions', { id: uid('v'), projectId: project.id, label, auto, at: Date.now(), data: structuredClone(project) });
    const autos = (await projects.versions(project.id)).filter((v) => v.auto);
    for (const v of autos.slice(15)) await db.del('versions', v.id);
  },
  removeVersion: (id) => db.del('versions', id),
};

export async function storageEstimate() {
  const e = (await navigator.storage?.estimate?.()) || {};
  const persisted = (await navigator.storage?.persisted?.()) || false;
  return { usage: e.usage || 0, quota: e.quota || 0, free: Math.max(0, (e.quota || 0) - (e.usage || 0)), persisted };
}
