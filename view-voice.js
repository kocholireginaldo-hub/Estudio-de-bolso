// Voice Studio: roteiro em blocos, geração por provedor, efeitos e montagem de vinhetas.
import { h, button, sheet, menu, toast, fail, task, slider, select, field, empty } from './ui.js';
import { store, commit, addMediaToProject, trackById } from './store.js';
import { media } from './storage.js';
import { settings, saveSettings, secrets } from './prefs.js';
import { PROVIDERS, STYLES, newBlock, splitSentences, words, assemble, pronounce } from './tts.js';
import { VOICE_FX, PRESETS } from './presets.js';
import { newEffect } from './effects.js';
import { processBuffer } from './engine.js';
import { runJob, channelsOf } from './jobs.js';
import { exportMediaSheet } from './view-library.js';
import { playList, miniPlayer } from './view-player.js';
import * as edit from './edit.js';

const voiceCache = new Map(), audioCache = new Map();
const results = [];

export async function applyVoiceEffect(mediaId, fx) {
  const m = await media.get(mediaId), buf = await media.buffer(mediaId);
  let channels = channelsOf(buf).map((c) => c.slice());
  if (fx.shift) channels = await runJob('shift', { channels, sampleRate: buf.sampleRate, options: fx.shift });
  if (fx.chain.length) {
    const input = new AudioBuffer({ numberOfChannels: channels.length, length: channels[0].length, sampleRate: buf.sampleRate });
    channels.forEach((c, i) => input.copyToChannel(c, i));
    const tail = fx.chain.some(([t]) => ['reverb', 'delay', 'echo'].includes(t)) ? 2 : 0;
    channels = await processBuffer(input, fx.chain.map(([t, p]) => newEffect(t, p)), { tail });
  }
  return media.createPcm({ name: `${m.name} — ${fx.name}`, channels, sampleRate: buf.sampleRate, category: 'Locuções', origin: 'voicefx' });
}

/** Voz + fundo musical em duas faixas, com ducking e saída em fade. */
export async function buildSpot(voiceId, bedId, { intro = 1.5, outro = 2.5, duckDb = -14 } = {}) {
  const voice = await media.get(voiceId), bed = await media.get(bedId);
  const start = store.project.tracks.reduce((m, t) => Math.max(m, ...t.regions.map((r) => r.start + r.duration)), 0);
  const at = start ? start + 1 : 0;
  const v = await addMediaToProject(voiceId, { start: at + intro, type: 'locucao', name: 'Locução' });
  const length = Math.min(bed.duration, intro + voice.duration + outro);
  const b = await addMediaToProject(bedId, { start: at, type: 'playback', name: 'Fundo musical' });
  commit('Ajustar fundo', () => { const r = trackById(b.id).regions[0]; r.duration = length; r.fadeIn = 0.2; r.fadeOut = Math.min(outro, length / 3); }, { kind: 'structure' });
  await edit.duck(b.id, v.id, { amountDb: duckDb });
  return { voice: v, bed: b, short: bed.duration < intro + voice.duration };
}

export function mount(root, app) {
  const p = store.project;
  p.voiceScript ||= { blocks: [newBlock()], dictionary: [], voice: {}, style: 'natural', model: '' };
  const script = () => store.project.voiceScript;
  const save = (fn) => commit('Roteiro', (x) => fn(x.voiceScript), { history: false, kind: 'voice' });
  let provider = PROVIDERS[settings.ttsProvider] ? settings.ttsProvider : 'gemini';
  const config = h('div', { class: 'stack' }), blocks = h('div', { class: 'blocks' }), output = h('div', { class: 'list' });
  let gender = '';

  async function paintConfig() {
    const prov = PROVIDERS[provider];
    const voiceSel = h('div', { class: 'stack' });
    const loadVoices = async (force) => {
      if (force) voiceCache.delete(provider);
      try {
        const list = voiceCache.get(provider) || (await prov.voices());
        voiceCache.set(provider, list);
        const shown = list.filter((v) => !gender || v.gender === gender);
        if (!shown.some((v) => v.id === script().voice[provider]) && shown.length) save((s) => (s.voice[provider] = shown[0].id));
        voiceSel.replaceChildren(shown.length ? field('Voz', select(shown.map((v) => [v.id, `${v.name}${v.gender ? (v.gender === 'F' ? ' · feminina' : ' · masculina') : ''}`]), script().voice[provider], (v) => save((s) => (s.voice[provider] = v)), 'Voz')) : h('p', { class: 'hint' }, 'Nenhuma voz com esse filtro.'));
      } catch (e) { voiceSel.replaceChildren(h('p', { class: 'hint warn' }, e.message)); }
    };
    const needsKey = prov.key && !secrets.get(prov.key) && !(provider === 'gemini' && settings.geminiProxy);
    config.replaceChildren(
      field('Serviço de voz', select(Object.entries(PROVIDERS).map(([k, v]) => [k, v.name]), provider, (v) => { provider = v; saveSettings({ ttsProvider: v }); paintConfig(); paintBlocks(); }, 'Serviço de voz'), prov.note),
      needsKey ? h('div', { class: 'notice' }, h('p', {}, 'Este serviço precisa da sua chave de acesso. Nenhuma outra função do estúdio depende dela.'), button('Informar chave', () => app.go('ajustes/voz'), { icon: 'settings', kind: 'primary' })) : '',
      h('div', { class: 'grid2' },
        field('Mostrar vozes', select([['', 'Todas'], ['F', 'Femininas'], ['M', 'Masculinas']], gender, (v) => { gender = v; loadVoices(); }, 'Gênero')),
        prov.supports.style ? field('Interpretação', select(STYLES.map((s) => [s[0], s[1]]), script().style, (v) => save((s) => (s.style = v)), 'Interpretação')) : h('span', {}),
        prov.models ? field('Modelo', select(prov.models.map((m) => [m, m]), prov.models.includes(script().model) ? script().model : prov.models[0], (v) => save((s) => (s.model = v)), 'Modelo')) : h('span', {})),
      voiceSel, button('Atualizar lista de vozes', () => loadVoices(true), { kind: 'ghost' }));
    if (!needsKey) loadVoices(); else voiceSel.replaceChildren();
  }

  function paintBlocks() {
    const sup = PROVIDERS[provider].supports;
    blocks.replaceChildren(...script().blocks.map((b, i) => {
      const chips = h('div', { class: 'words' });
      const paintWords = () => chips.replaceChildren(...words(b.text).map((w, k) => h('button', { type: 'button', 'aria-pressed': String(b.emphasis.includes(k)), onclick: () => { save((s) => { const x = s.blocks[i]; x.emphasis = x.emphasis.includes(k) ? x.emphasis.filter((n) => n !== k) : [...x.emphasis, k]; b.emphasis = x.emphasis; }); paintWords(); } }, w)));
      paintWords();
      const area = h('textarea', { class: 'text', rows: 3, value: b.text, placeholder: 'Escreva ou cole o texto deste trecho', 'aria-label': `Texto do trecho ${i + 1}`, maxLength: 4000, oninput: () => { b.text = area.value; save((s) => { s.blocks[i].text = area.value; s.blocks[i].emphasis = []; }); b.emphasis = []; paintWords(); } });
      const set = (k) => (v) => { b[k] = v; save((s) => (s.blocks[i][k] = v)); };
      const more = h('details', {}, h('summary', {}, 'Ênfase, pausa e entonação'),
        h('p', { class: 'hint' }, 'Toque nas palavras que devem ganhar destaque.'), chips,
        slider({ label: 'Pausa depois', min: 0, max: 4, step: 0.05, unit: 's', def: 0.35 }, b.pause, set('pause')),
        sup.rate || provider === 'gemini' ? slider({ label: 'Velocidade', min: 0.5, max: 1.6, step: 0.05, unit: '%', def: 1 }, b.rate, set('rate')) : '',
        sup.pitch ? slider({ label: 'Altura da voz', min: -6, max: 6, step: 0.5, unit: 'st', def: 0 }, b.pitch, set('pitch')) : '',
        slider({ label: 'Volume do trecho', min: -12, max: 6, step: 0.5, unit: 'dB', def: 0 }, b.gain, set('gain')));
      return h('article', { class: 'block' }, area, more, h('div', { class: 'row' },
        button('Ouvir trecho', () => generate([script().blocks[i]], true), { icon: 'play' }),
        script().blocks.length > 1 ? button('', () => { save((s) => s.blocks.splice(i, 1)); paintBlocks(); }, { icon: 'trash', title: 'Remover trecho', kind: 'ghost' }) : null));
    }));
  }

  async function synthBlock(b) {
    const prov = PROVIDERS[provider], voice = script().voice[provider];
    if (!voice) throw new Error('Escolha uma voz.');
    const model = prov.models?.includes(script().model) ? script().model : prov.models?.[0];
    const key = JSON.stringify([provider, voice, model, script().style, script().dictionary, b.text, b.emphasis, b.rate, b.pitch]);
    if (!audioCache.has(key)) {
      const bytes = await prov.synth({ block: b, voice, dictionary: script().dictionary, style: script().style, model });
      const buf = await media.decode(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
      audioCache.set(key, buf.getChannelData(0).slice());
      if (audioCache.size > 60) audioCache.delete(audioCache.keys().next().value);
    }
    return audioCache.get(key);
  }

  async function generate(list = script().blocks, preview = false) {
    const todo = list.filter((b) => b.text.trim());
    if (!todo.length) return toast('Escreva o texto da locução.');
    await task('Gerando locução…', async (step) => {
      const parts = [];
      for (const [i, b] of todo.entries()) { step(`Gerando trecho ${i + 1} de ${todo.length}…`); parts.push({ pcm: await synthBlock(b), pause: preview || i === todo.length - 1 ? 0.05 : b.pause, gain: b.gain }); }
      const rate = media.decodeRate;
      const m = await media.createPcm({ name: `${preview ? 'Prévia' : 'Locução'}: ${todo[0].text.trim().slice(0, 36)}`, channels: [assemble(parts, rate)], sampleRate: rate, category: 'Locuções', origin: 'tts' });
      if (preview) { await playList([m], 0); results.unshift(m.id); }
      else { results.unshift(m.id); toast('Locução pronta e salva na biblioteca.'); }
      await paintResults();
    });
  }

  function resultActions(m) {
    menu(m.name, [
      ['Inserir no multipista', 'tracks', async () => { await addMediaToProject(m.id, { type: 'locucao' }); toast('Locução inserida em uma nova faixa.'); }],
      ['Inserir e editar na timeline', 'editor', async () => { await addMediaToProject(m.id, { type: 'locucao' }); app.go('editor'); }],
      ['Aplicar efeito de voz', 'fx', () => menu('Efeitos de voz (gera uma cópia)', VOICE_FX.map((fx) => [fx.name, 'fx', () => task(`Aplicando ${fx.name}…`, async () => { const n = await applyVoiceEffect(m.id, fx); results.unshift(n.id); await paintResults(); await playList([n], 0); })]))],
      ['Equalizar com preset de voz', 'mixer', () => menu('Presets (gera uma cópia)', Object.entries(PRESETS.Voz).map(([name, chain]) => [name, 'mixer', () => task('Processando…', async () => { const n = await applyVoiceEffect(m.id, { name, chain }); results.unshift(n.id); await paintResults(); })]))],
      ['Criar vinheta ou propaganda', 'voice', () => spotSheet(m)],
      ['Exportar ou compartilhar', 'share', () => exportMediaSheet(m)],
    ]);
  }

  async function spotSheet(voice) {
    const beds = (await media.list()).filter((x) => x.id !== voice.id && !x.incomplete);
    if (!beds.length) return toast('Importe um fundo musical na biblioteca ou crie uma batida primeiro.');
    const s = sheet('Vinheta ou propaganda');
    const opt = { bed: (beds.find((b) => ['Fundos musicais', 'Playbacks', 'Músicas'].includes(b.category)) || beds[0]).id, intro: 1.5, outro: 2.5, duckDb: -14 };
    s.body.append(field('Fundo musical', select(beds.map((b) => [b.id, b.name]), opt.bed, (v) => (opt.bed = v), 'Fundo')),
      slider({ label: 'Abertura sem voz', min: 0, max: 8, step: 0.1, unit: 's', def: 1.5 }, opt.intro, (v) => (opt.intro = v)),
      slider({ label: 'Encerramento', min: 0.5, max: 8, step: 0.1, unit: 's', def: 2.5 }, opt.outro, (v) => (opt.outro = v)),
      slider({ label: 'Fundo sob a voz', min: -30, max: -3, step: 1, unit: 'dB', def: -14 }, opt.duckDb, (v) => (opt.duckDb = v)),
      button('Montar no multipista', () => { s.close(); task('Montando…', async () => { const r = await buildSpot(voice.id, opt.bed, opt); if (r.short) toast('O fundo é mais curto que a locução: duplique o trecho no editor.', 'warn'); app.go('pistas'); }); }, { kind: 'primary', icon: 'tracks' }));
  }

  async function paintResults() {
    const list = (await Promise.all(results.slice(0, 20).map((id) => media.get(id)))).filter(Boolean);
    const older = (await media.list()).filter((m) => m.category === 'Locuções' && !results.includes(m.id)).slice(0, 8);
    const all = [...list, ...older];
    output.replaceChildren(...(all.length ? all.map((m) => h('div', { class: 'item' }, button('', () => playList(all, all.indexOf(m)).catch(fail), { icon: 'play', title: `Ouvir ${m.name}`, kind: 'round' }),
      h('button', { type: 'button', class: 'main', onclick: () => resultActions(m) }, h('b', {}, m.name), h('small', {}, `${m.duration.toFixed(1)} s`)), button('', () => resultActions(m), { icon: 'more', title: 'Usar esta locução', kind: 'ghost' })))
      : [empty('Nenhuma locução ainda', 'As vozes geradas aparecem aqui, prontas para o multipista. Gravações suas também podem receber os efeitos de voz pelo editor.')]));
  }

  function dictionarySheet() {
    const s = sheet('Dicionário de pronúncia');
    const list = h('div', { class: 'list' });
    const paint = () => list.replaceChildren(...script().dictionary.map((d, i) => h('div', { class: 'item' }, h('div', {}, h('b', {}, d.from), h('small', {}, `fala como “${d.to}”`)), button('', () => { save((x) => x.dictionary.splice(i, 1)); paint(); }, { icon: 'trash', title: 'Remover', kind: 'ghost' }))));
    const from = h('input', { class: 'text', placeholder: 'Como está escrito', 'aria-label': 'Palavra escrita' }), to = h('input', { class: 'text', placeholder: 'Como deve soar', 'aria-label': 'Pronúncia' });
    s.body.append(h('p', { class: 'hint' }, 'Útil para siglas, nomes e estrangeirismos. Ex.: “IBGE” → “i bê gê é”.'),
      h('form', { onsubmit: (e) => { e.preventDefault(); if (!from.value.trim() || !to.value.trim()) return; save((x) => x.dictionary.push({ from: from.value.trim(), to: to.value.trim() })); from.value = to.value = ''; paint(); } }, h('div', { class: 'grid2' }, from, to), h('button', { class: 'btn primary', type: 'submit' }, 'Adicionar')), list);
    paint();
  }

  function deviceVoice() {
    if (!('speechSynthesis' in window)) return toast('Este aparelho não oferece voz do sistema.');
    const text = script().blocks.map((b) => pronounce(b.text, script().dictionary).map((x) => x.sub ?? x.text).join('')).join('. ').trim();
    if (!text) return toast('Escreva o texto primeiro.');
    speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text); u.lang = 'pt-BR'; u.voice = speechSynthesis.getVoices().find((v) => v.lang.replace('_', '-') === 'pt-BR') || null;
    speechSynthesis.speak(u);
    toast('Ensaio com a voz do aparelho. O sistema não permite gravar este áudio.');
  }

  root.append(h('div', { class: 'page voice' }, h('h1', {}, 'Voice Studio'), config,
    h('h2', {}, 'Roteiro'), blocks,
    h('div', { class: 'row wrap' },
      button('Novo trecho', () => { save((s) => s.blocks.push(newBlock())); paintBlocks(); }, { icon: 'plus' }),
      button('Separar em frases', () => { const parts = script().blocks.flatMap((b) => splitSentences(b.text).map((t) => ({ ...newBlock(t), rate: b.rate, pitch: b.pitch }))); if (!parts.length) return toast('Escreva o texto primeiro.'); commit('Separar em frases', (x) => (x.voiceScript.blocks = parts), { kind: 'voice' }); paintBlocks(); }, { icon: 'split' }),
      button('Pronúncia', dictionarySheet, { icon: 'edit' }),
      button('Ensaiar sem internet', deviceVoice, { icon: 'headphones' })),
    h('div', { class: 'sticky-action' }, button('Gerar locução', () => generate(), { icon: 'voice', kind: 'primary big' })),
    h('h2', {}, 'Locuções'), output), miniPlayer());
  paintConfig().catch(fail); paintBlocks(); paintResults().catch(fail);
  return { change(d) { if (d.kind === 'history') { paintBlocks(); } }, destroy() { globalThis.speechSynthesis?.cancel(); } };
}
