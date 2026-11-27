// Importação de áudio, pacote portátil .studio, mixagem final e stems.
import { media, projects, sha256, uid } from './storage.js';
import { makeZip, readZip } from './zip.js';
import { render } from './engine.js';
import { runJob, channelsOf } from './jobs.js';
import { decodeWav, encodeWav, dbToGain, loudness, truePeak, gainToDb } from './dsp.js';
import { normalizeProject, saveNow, addMediaToProject, setProject, SCHEMA } from './store.js';

export const AUDIO_ACCEPT = 'audio/*,.mp3,.wav,.ogg,.opus,.m4a,.aac,.flac,.webm';
export const safeName = (s) => (s || 'audio').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '-').slice(0, 60) || 'audio';

export async function importAudioToProject(files, onStep) {
  const made = [], errors = [];
  for (const [i, f] of [...files].entries()) {
    onStep?.(`Importando ${f.name} (${i + 1} de ${files.length})`);
    try {
      if (/\.(studio|zip)$/i.test(f.name)) { errors.push(`${f.name}: para abrir um projeto use “Importar projeto”.`); continue; }
      const m = await media.importFile(f, { category: 'Arquivos importados' });
      await addMediaToProject(m.id, { type: 'importado', name: m.name.slice(0, 40) });
      made.push(m);
    } catch (e) { errors.push(`${f.name}: ${e.message}`); }
  }
  return { made, errors };
}

function mediaIds(p) {
  const ids = new Set();
  for (const t of p.tracks) { for (const r of t.regions) ids.add(r.mediaId); if (t.frozen) { ids.add(t.frozen.mediaId); t.frozen.regions.forEach((r) => ids.add(r.mediaId)); } }
  for (const pad of p.beat?.pads || []) if (pad.mediaId) ids.add(pad.mediaId);
  return [...ids];
}

export async function exportProject(project, onStep) {
  await saveNow();
  const p = structuredClone(project), entries = [], list = [];
  const ids = mediaIds(p);
  for (const [i, id] of ids.entries()) {
    const m = await media.get(id);
    if (!m) throw new Error('Um áudio usado no projeto não está mais no armazenamento. Remova a região com defeito antes de exportar.');
    onStep?.(`Empacotando ${m.name} (${i + 1} de ${ids.length})`);
    const blob = await media.blob(id);
    const file = `media/${id}.${m.kind === 'file' ? 'orig' : 'wav'}`;
    list.push({ id, file, name: m.name, category: m.category, origin: m.origin, kind: m.kind, mime: m.mime || 'audio/wav', duration: m.duration, sampleRate: m.sampleRate, channels: m.channels, bytes: blob.size, sha256: await sha256(blob), favorite: m.favorite });
    entries.push({ name: file, data: blob });
  }
  const manifest = { format: 'estudio-studio', version: 1, schema: SCHEMA, exportedAt: new Date().toISOString(), media: list };
  entries.unshift({ name: 'manifest.json', data: JSON.stringify(manifest, null, 1) }, { name: 'project.json', data: JSON.stringify(p) });
  return makeZip(entries);
}

export async function importProject(file, onStep) {
  const zip = await readZip(file);
  if (!zip.has('manifest.json') || !zip.has('project.json')) throw new Error('Este arquivo não é um projeto .studio.');
  const manifest = JSON.parse(await (await zip.get('manifest.json').blob()).text());
  if (manifest.format !== 'estudio-studio' || manifest.version > 1) throw new Error('Formato de projeto não reconhecido ou mais novo que este aplicativo.');
  const p = normalizeProject(JSON.parse(await (await zip.get('project.json').blob()).text()));
  const remap = new Map(), created = [];
  try {
    for (const [i, item] of manifest.media.entries()) {
      onStep?.(`Restaurando ${item.name} (${i + 1} de ${manifest.media.length})`);
      const entry = zip.get(item.file);
      if (!entry) throw new Error(`O pacote não contém o áudio “${item.name}”.`);
      const blob = await entry.blob();
      if (item.sha256 && (await sha256(blob)) !== item.sha256) throw new Error(`O áudio “${item.name}” falhou na verificação de integridade.`);
      const existing = await media.get(item.id);
      // reaproveita a mídia idêntica já presente; nunca sobrescreve um original
      if (existing && !existing.incomplete && (await sha256(await media.blob(item.id))) === item.sha256) continue;
      const id = existing ? uid('m') : item.id;
      if (item.kind === 'file') {
        await media.importFile(new File([blob], item.name, { type: item.mime }), { id, name: item.name, category: item.category, origin: item.origin });
      } else {
        const wav = decodeWav(new Uint8Array(await blob.arrayBuffer()));
        const w = await media.writer({ id, name: item.name, sampleRate: wav.sampleRate, channels: wav.channels.length, category: item.category, origin: item.origin });
        for (let at = 0; at < wav.channels[0].length; at += 1 << 18) w.write(wav.channels.map((c) => c.slice(at, at + (1 << 18))));
        await w.close();
      }
      if (item.favorite) await media.update(id, { favorite: true });
      created.push(id);
      if (id !== item.id) remap.set(item.id, id);
    }
  } catch (e) {
    for (const id of created) await media.remove(id);
    throw e;
  }
  const fix = (r) => { if (remap.has(r.mediaId)) r.mediaId = remap.get(r.mediaId); };
  for (const t of p.tracks) { t.regions.forEach(fix); if (t.frozen) { fix(t.frozen); t.frozen.regions.forEach(fix); } }
  for (const pad of p.beat?.pads || []) if (pad.mediaId) fix(pad);
  if (await projects.get(p.id)) { p.id = uid('p'); p.name = `${p.name} (importado)`; }
  p.updatedAt = Date.now();
  await saveNow();
  await projects.save(p);
  setProject(p);
  return p;
}

/** Ajusta o volume final sem nunca ultrapassar -1 dBTP. */
export function normalizeChannels(channels, sampleRate, mode) {
  if (mode === 'off') return { gainDb: 0, limited: false };
  const tp = gainToDb(truePeak(channels));
  let want;
  if (mode === 'peak') want = -1 - tp;
  else {
    const l = loudness(channels, sampleRate).integrated;
    if (!Number.isFinite(l)) return { gainDb: 0, limited: false };
    want = Number(mode.replace('lufs', '')) - l;
  }
  const gainDb = tp > -150 ? Math.min(want, -1 - tp) : 0;
  const g = dbToGain(gainDb);
  for (const c of channels) for (let i = 0; i < c.length; i++) c[i] *= g;
  return { gainDb, limited: want - gainDb > 0.1 };
}

export async function encodeChannels(channels, sampleRate, { format, bits = 24, kbps = 192 }, onProgress) {
  const data = format === 'mp3' ? await runJob('mp3', { channels, sampleRate, kbps }, onProgress) : await runJob('wav', { channels, sampleRate, bits });
  return new Blob([data], { type: format === 'mp3' ? 'audio/mpeg' : 'audio/wav' });
}

export async function mixdown(project, opts, onStep) {
  const rate = opts.format === 'mp3' && ![32000, 44100, 48000].includes(opts.sampleRate) ? 48000 : opts.sampleRate;
  onStep?.('Renderizando a mixagem…');
  const buf = await render(project, { sampleRate: rate, start: opts.start || 0, end: opts.end ?? null });
  const channels = channelsOf(buf).map((c) => c.slice());
  const norm = normalizeChannels(channels, rate, opts.normalize || 'off');
  onStep?.('Medindo o resultado…');
  const report = await runJob('analyze', { channels, sampleRate: rate });
  onStep?.(opts.format === 'mp3' ? 'Codificando MP3…' : 'Gerando WAV…');
  const blob = await encodeChannels(channels, rate, opts, (p) => onStep?.(`Codificando MP3… ${Math.round(p * 100)}%`));
  return { blob, report, norm, sampleRate: rate, name: `${safeName(project.name)}.${opts.format}`, channels };
}

/** Uma faixa por arquivo (pós-efeitos, pós-fader), em um ZIP. */
export async function exportStems(project, opts, onStep) {
  const used = project.tracks.filter((t) => t.regions.length);
  if (!used.length) throw new Error('Não há faixas com áudio.');
  const entries = [];
  const end = Math.max(...used.flatMap((t) => t.regions.map((r) => r.start + r.duration)));
  for (const [i, t] of used.entries()) {
    onStep?.(`Renderizando ${t.name} (${i + 1} de ${used.length})`);
    const buf = await render(project, { sampleRate: opts.sampleRate, tracks: [t.id], master: false, end });
    entries.push({ name: `${String(i + 1).padStart(2, '0')}-${safeName(t.name)}.wav`, data: new Blob([encodeWav(channelsOf(buf), opts.sampleRate, opts.bits)], { type: 'audio/wav' }) });
  }
  return makeZip(entries);
}

export function download(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name; document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}

export const canShare = (blob, name) => !!navigator.canShare?.({ files: [new File([blob], name, { type: blob.type })] });
export const share = (blob, name) => navigator.share({ files: [new File([blob], name, { type: blob.type })], title: name }).catch((e) => { if (e.name !== 'AbortError') throw e; });
