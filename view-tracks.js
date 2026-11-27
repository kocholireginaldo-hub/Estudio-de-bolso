// Gravador multipista: cabeçalhos de faixa, linha do tempo, nova faixa e ajustes de gravação.
import { h, button, sheet, menu, toast, fail, task, scribble, meter, slider, toggle, field, select, segmented, pickFiles, fmtTime, empty, confirmDialog } from './ui.js';
import { store, commit, trackById, addTrack, removeTrack, duplicateTrack, moveTrack, TRACK_TYPES, projectDuration } from './store.js';
import { createTimeline, viewState } from './timeline.js';
import { openChannel, importIntoTrack } from './view-channel.js';
import { importAudioToProject, importProject, AUDIO_ACCEPT } from './project-io.js';
import { recorder } from './recorder.js';
import { engine } from './engine.js';
import { settings, saveSettings } from './prefs.js';
import { exportSheet } from './view-home.js';
import * as edit from './edit.js';

const LANE = 92;

export function newTrackSheet(app) {
  const s = sheet('Nova faixa');
  let type = 'voz';
  const name = h('input', { class: 'text', placeholder: 'Nome automático', maxLength: 60, 'aria-label': 'Nome da faixa' });
  const types = h('div', { class: 'type-grid', role: 'radiogroup', 'aria-label': 'Tipo de faixa' });
  types.append(...Object.entries(TRACK_TYPES).map(([k, [label, color]]) => h('button', {
    type: 'button', role: 'radio', 'aria-checked': String(k === type), style: `--tape:${color}`,
    onclick: (e) => { type = k; for (const b of types.children) b.setAttribute('aria-checked', String(b === e.currentTarget)); },
  }, label)));
  const make = () => addTrack(type, name.value.trim() || undefined);
  s.body.append(types, name, h('div', { class: 'menu' },
    button('Criar faixa vazia', () => { make(); s.close(); }, { icon: 'plus', kind: 'primary' }),
    button('Criar e gravar agora', async () => {
      s.close();
      commit('Desarmar faixas', (p) => p.tracks.forEach((t) => (t.armed = false)), { history: false });
      const t = make();
      commit('Armar faixa', () => (trackById(t.id).armed = true), { history: false, kind: 'structure' });
      await recorder.start().catch(fail);
    }, { icon: 'mic', kind: 'record' }),
    button('Importar áudio (MP3, WAV e outros)', async () => {
      const files = await pickFiles(AUDIO_ACCEPT);
      if (!files.length) return;
      s.close();
      await task('Importando…', async (step) => { const r = await importAudioToProject(files, step); r.errors.forEach((m) => toast(m, 'error')); if (r.made.length) toast(`${r.made.length} arquivo(s) importado(s) como faixa.`); });
    }, { icon: 'upload' }),
    button('Abrir projeto multipista (.studio)', async () => {
      const [f] = await pickFiles('.studio,.zip,application/zip', false);
      if (!f) return;
      s.close();
      await task('Abrindo projeto…', async (step) => { await importProject(f, step); app.go('pistas'); });
    }, { icon: 'projects' })));
}

export function recordingSheet() {
  const s = sheet('Gravação e ritmo');
  const p = store.project;
  const num = (label, value, min, max, step, fn) => field(label, h('input', { class: 'text', type: 'number', value, min, max, step, inputMode: 'decimal', onchange: (e) => { const v = Math.min(max, Math.max(min, Number(e.target.value))); if (Number.isFinite(v)) { e.target.value = v; fn(v); } } }));
  const proj = (fn) => commit('Ajuste de gravação', fn, { history: false, kind: 'structure' });
  const live = h('div', { class: 'row wrap' });
  s.body.append(
    h('h3', {}, 'Andamento'),
    h('div', { class: 'grid2' }, num('BPM', p.bpm, 30, 300, 1, (v) => proj((x) => (x.bpm = v))), num('Tempos por compasso', p.beatsPerBar, 1, 12, 1, (v) => proj((x) => (x.beatsPerBar = Math.round(v))))),
    toggle('Metrônomo', p.metronome, (v) => proj((x) => (x.metronome = v)), 'O clique não é gravado. Use fones.'),
    field('Contagem antes de gravar', select([[0, 'Sem contagem'], [1, '1 compasso'], [2, '2 compassos']], settings.countInBars, (v) => saveSettings({ countInBars: v }), 'Contagem')),
    h('h3', {}, 'Retorno no fone'),
    toggle('Ouvir a entrada enquanto grava', settings.monitor, (v) => saveSettings({ monitor: v }), 'Somente com fones: no alto-falante haverá microfonia.'),
    toggle('Retorno com os efeitos da faixa', settings.monitorFx, (v) => saveSettings({ monitorFx: v }), 'Efeitos aumentam o atraso do retorno.'),
    slider({ label: 'Volume da voz no retorno', min: -40, max: 12, step: 0.5, unit: 'dB', def: -6 }, settings.monitorDb, (v) => { saveSettings({ monitorDb: v }); recorder.setMonitorLevel(v); }),
    slider({ label: 'Volume do playback', min: -40, max: 6, step: 0.5, unit: 'dB', def: 0 }, settings.playbackDb, (v) => { saveSettings({ playbackDb: v }); if (recorder.state !== 'idle') engine.playbackLevel.gain.value = Math.pow(10, v / 20); }),
    h('p', { class: 'hint' }, 'Esses volumes valem só para a escuta e não alteram o que é gravado.'),
    h('h3', {}, 'Punch in / out'),
    toggle('Regravar apenas um trecho', p.punch.on, (v) => proj((x) => (x.punch.on = v))),
    h('div', { class: 'grid2' }, num('Entrada (s)', p.punch.in, 0, 36000, 0.1, (v) => proj((x) => (x.punch.in = v))), num('Saída (s)', p.punch.out, 0, 36000, 0.1, (v) => proj((x) => (x.punch.out = v))),
      num('Pré-rolagem (s)', settings.preRoll, 0, 30, 0.5, (v) => saveSettings({ preRoll: v }))),
    h('h3', {}, 'Repetição'),
    h('div', { class: 'grid2' }, num('Início (s)', p.loop.start, 0, 36000, 0.1, (v) => proj((x) => (x.loop.start = v))), num('Fim (s)', p.loop.end, 0, 36000, 0.1, (v) => proj((x) => (x.loop.end = v)))),
    live);
  const sel = viewState.selection;
  if (sel) live.append(button('Usar seleção no punch', () => { proj((x) => (x.punch = { on: true, in: sel.start, out: sel.end })); s.close(); }), button('Usar seleção na repetição', () => { proj((x) => (x.loop = { on: true, start: sel.start, end: sel.end })); s.close(); }));
}

function trackMenu(app, t) {
  menu(t.name, [
    ['Equalizador', 'mixer', () => openChannel(t.id, 'eq')], ['Efeitos', 'fx', () => openChannel(t.id, 'fx')],
    ['Propriedades, nome e entrada', 'settings', () => openChannel(t.id, 'track')],
    ['Editar áudio', 'editor', () => { store.selection = { trackId: t.id, regionId: null }; app.go('editor'); }],
    ['Importar áudio nesta faixa', 'upload', () => importIntoTrack(t.id)],
    ['Duplicar', 'copy', () => duplicateTrack(t.id)], ['Mover para cima', 'up', () => moveTrack(t.id, -1)], ['Mover para baixo', 'down', () => moveTrack(t.id, 1)],
    ['Remover faixa', 'trash', async () => { if (await confirmDialog(`Remover “${t.name}”? Os áudios continuam na Biblioteca e você pode desfazer.`, { ok: 'Remover faixa', danger: true })) removeTrack(t.id); }, 'danger'],
  ]);
}

export function mount(root, app) {
  const headers = h('div', { class: 'track-heads' });
  let meters = [];
  const timeline = createTimeline({
    tracks: () => store.project.tracks, laneHeight: () => LANE, scroller: () => scroll,
    onSelect: () => paintRegionBar(),
    onRegionMenu: (t, r) => menu(r.name || t.name, [
      ['Abrir no editor', 'editor', () => app.go('editor')],
      ['Dividir no cursor', 'split', () => edit.split(t.id, engine.position)],
      ['Copiar', 'copy', () => edit.copyRange(t.id, r.start, r.start + r.duration)],
      ['Colar no cursor', 'paste', () => edit.paste(t.id, engine.position)],
      ['Apagar trecho', 'trash', () => edit.deleteRange(t.id, r.start, r.start + r.duration), 'danger'],
    ]),
  });
  const scroll = h('div', { class: 'arrange' }, headers, timeline.el);
  const regionBar = h('div', { class: 'region-bar', hidden: true });

  function paintRegionBar() {
    const sel = viewState.selection, t = trackById(store.selection.trackId), r = t?.regions.find((x) => x.id === store.selection.regionId);
    const range = sel && viewState.tool === 'select' ? sel : r ? { trackId: t.id, start: r.start, end: r.start + r.duration } : null;
    regionBar.hidden = !range;
    if (!range) return;
    const run = (fn) => () => { try { fn(); } catch (e) { fail(e); } };
    regionBar.replaceChildren(
      h('span', {}, `${fmtTime(range.start, false)} – ${fmtTime(range.end, false)}`),
      button('', run(() => edit.split(range.trackId, engine.position)), { icon: 'split', title: 'Dividir no cursor' }),
      button('', run(() => { edit.copyRange(range.trackId, range.start, range.end); toast('Copiado.'); }), { icon: 'copy', title: 'Copiar' }),
      button('', run(() => edit.paste(range.trackId, engine.position)), { icon: 'paste', title: 'Colar no cursor', disabled: !edit.hasClipboard() }),
      button('', run(() => edit.deleteRange(range.trackId, range.start, range.end)), { icon: 'trash', title: 'Apagar' }),
      button('Editar', () => { store.selection.trackId = range.trackId; app.go('editor'); }, { icon: 'editor' }));
  }

  function paintHeads() {
    meters = [];
    headers.replaceChildren(h('div', { class: 'ruler-space' }), ...store.project.tracks.map((t) => {
      const m = meter(`Nível de ${t.name}`); meters.push([t.id, m]);
      const flag = (key, label, title, cls) => h('button', { type: 'button', class: `flag ${cls}`, title, 'aria-label': `${title}: ${t.name}`, 'aria-pressed': String(t[key]), onclick: () => {
        if (recorder.state !== 'idle' && key === 'armed') return toast('Pare a gravação para mudar o armamento.');
        commit(title, () => (trackById(t.id)[key] = !trackById(t.id)[key]), { kind: 'mix' }); paintHeads();
      } }, label);
      return h('div', { class: 'track-head', 'aria-current': t.id === store.selection.trackId ? 'true' : undefined },
        h('div', { class: 'info' },
          scribble(t.name, t.color, { onclick: () => trackMenu(app, t), title: `Opções de ${t.name}` }),
          h('div', { class: 'flags' }, flag('armed', 'R', 'Armar para gravar', 'arm'), flag('mute', 'M', 'Silenciar', 'mute'), flag('solo', 'S', 'Solo', 'solo'),
            h('button', { type: 'button', class: 'flag', 'aria-label': `Efeitos de ${t.name}`, onclick: () => openChannel(t.id, 'eq') }, 'FX')),
          (() => { const v = h('input', { type: 'range', min: -60, max: 12, step: 0.5, value: t.volume, 'aria-label': `Volume de ${t.name}` }); v.addEventListener('input', () => commit('Volume', () => (trackById(t.id).volume = Number(v.value)), { key: t.id + 'vol' })); return v; })()),
        m);
    }));
    const has = store.project.tracks.length > 0;
    hint.hidden = has; scroll.hidden = !has;
  }

  const hint = empty('Comece pela primeira faixa', 'Grave voz ou instrumento, ou importe um playback para cantar por cima.', button('Nova faixa', () => newTrackSheet(app), { icon: 'plus', kind: 'primary' }));
  const tool = segmented([['move', 'Mover'], ['select', 'Selecionar']], viewState.tool, (v) => { viewState.tool = v; if (v === 'move') viewState.selection = null; timeline.invalidate(); paintRegionBar(); }, 'Ferramenta');
  const snapBtn = button('Grade', () => { viewState.snap = !viewState.snap; snapBtn.setAttribute('aria-pressed', String(viewState.snap)); }, { pressed: viewState.snap, title: 'Alinhar às batidas' });
  root.append(
    h('div', { class: 'toolbar' },
      button('Nova faixa', () => newTrackSheet(app), { icon: 'plus', kind: 'primary new-track' }), tool,
      button('', () => timeline.zoom(1.4), { icon: 'zoomIn', title: 'Aproximar' }), button('', () => timeline.zoom(1 / 1.4), { icon: 'zoomOut', title: 'Afastar' }), button('', () => timeline.fit(), { icon: 'fit', title: 'Ver o projeto inteiro' }),
      snapBtn, button('Gravação', recordingSheet, { icon: 'metronome' }), button('Exportar', exportSheet, { icon: 'download' })),
    hint, scroll, regionBar);
  paintHeads(); paintRegionBar();
  if (projectDuration() > 0) requestAnimationFrame(() => { if (viewState.start === 0) timeline.fit(0, Math.max(8, projectDuration() * 1.1)); });

  return {
    frame(t) {
      if (!scroll.hidden) timeline.frame(t);
      const rec = recorder.state !== 'idle' ? recorder.session : null;
      for (const [id, m] of meters) {
        const item = rec?.items.find((i) => i.trackId === id), armed = trackById(id)?.armed;
        if (armed && recorder.input) { const ch = recorder.routes(trackById(id))[0]; m.update(engine.level(recorder.input.analysers[ch])); }
        else if (!item) m.update(engine.state === 'playing' ? engine.level(engine.mix?.channels.get(id)?.analyser) : { peak: -90, rms: -90 });
      }
    },
    change(d) { timeline.invalidate(); if (d.kind === 'structure' || d.kind === 'history') paintHeads(); if (d.kind !== 'mix') paintRegionBar(); },
    recording() { paintHeads(); },
    destroy() { timeline.destroy(); },
  };
}
