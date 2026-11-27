// Editor de áudio não destrutivo de uma faixa.
import { h, button, sheet, menu, toast, fail, task, scribble, slider, fmtTime, empty } from './ui.js';
import { store, trackById, findRegion } from './store.js';
import { createTimeline, viewState } from './timeline.js';
import { openChannel } from './view-channel.js';
import { engine } from './engine.js';
import { PRESETS, VOICE_FX } from './presets.js';
import { newEffect } from './effects.js';
import * as edit from './edit.js';

export function mount(root, app) {
  const p = () => store.project;
  if (!p().tracks.length) { root.append(empty('Nada para editar ainda', 'Grave ou importe um áudio no gravador multipista.', button('Abrir o multipista', () => app.go('pistas'), { icon: 'tracks', kind: 'primary' }))); return {}; }
  let trackId = trackById(store.selection.trackId) ? store.selection.trackId : p().tracks[0].id;
  const track = () => trackById(trackId) || p().tracks[0];
  const prevTool = viewState.tool;
  viewState.tool = 'select';
  if (viewState.selection?.trackId !== trackId) viewState.selection = null;
  const picked = findRegion(store.selection.regionId);
  if (picked?.track.id === trackId) viewState.selection = { trackId, start: picked.region.start, end: picked.region.start + picked.region.duration };

  const timeline = createTimeline({ tracks: () => [track()], laneHeight: () => 'fill', onSelect: () => paintInfo(), amp: 1 });
  const info = h('div', { class: 'sel-info', 'aria-live': 'polite' });
  const range = () => {
    const s = viewState.selection;
    if (s && s.trackId === trackId && s.end - s.start > 0.005) return s;
    throw new Error('Selecione um trecho: arraste o dedo sobre a forma de onda.');
  };
  const run = (fn, msg) => async () => { try { await fn(range()); if (msg) toast(msg); } catch (e) { fail(e); } };
  const heavy = (label, fn) => async () => { try { const r = range(); await task(label, () => fn(r)); } catch (e) { fail(e); } };
  const select_ = (a, b) => { viewState.selection = { trackId, start: a, end: b }; timeline.invalidate(); paintInfo(); };

  function paintInfo() {
    const s = viewState.selection;
    info.textContent = s && s.trackId === trackId ? `Seleção ${fmtTime(s.start)} a ${fmtTime(s.end)} (${(s.end - s.start).toFixed(2)} s)` : 'Arraste sobre a onda para selecionar um trecho.';
  }

  function amountSheet() {
    const s = sheet('Ajustar volume do trecho');
    let db = 3;
    s.body.append(slider({ label: 'Variação', min: -24, max: 24, step: 0.5, unit: 'dB', def: 0 }, db, (v) => (db = v)), button('Aplicar', run((r) => { edit.gainRange(trackId, r.start, r.end, db); s.close(); }), { kind: 'primary' }));
  }

  function processSheet() {
    try { range(); } catch (e) { return fail(e); }
    const s = sheet('Processar trecho', { wide: true });
    const go = (label, opts) => { s.close(); heavy(`${label}…`, async (r) => { await edit.processRange(trackId, r.start, r.end, { ...opts, label }); toast('Trecho processado. O áudio original foi preservado.'); })(); };
    const fxChips = (items) => h('div', { class: 'chips' }, items.map(([label, opts]) => h('button', { type: 'button', class: 'chip', onclick: () => go(label, opts) }, label)));
    let amount = 18, sens = 1.6, profile = null, semi = 0, form = 0;
    const profileBtn = button('Usar a seleção atual como amostra de ruído', () => { const r = range(); profile = { trackId, start: r.start, end: r.end }; profileBtn.querySelector('span').textContent = `Amostra: ${fmtTime(r.start)} a ${fmtTime(r.end)}`; });
    s.body.append(
      h('p', { class: 'hint' }, 'Cada processo gera um novo áudio para o trecho. O original fica na biblioteca e dá para desfazer.'),
      h('h3', {}, 'Efeitos da faixa'), button('Aplicar a cadeia atual da faixa ao trecho', () => { const fx = track().effects; if (!fx.some((e) => e.enabled)) return toast('A faixa não tem efeitos ligados.'); go('Cadeia aplicada', { effects: structuredClone(fx) }); }, { icon: 'fx' }),
      h('h3', {}, 'Efeitos de voz'), fxChips(VOICE_FX.map((v) => [v.name, { shift: v.shift, effects: v.chain.map(([t, pr]) => newEffect(t, pr)) }])),
      h('h3', {}, 'Presets de voz'), fxChips(Object.entries(PRESETS.Voz).map(([n, chain]) => [n, { effects: chain.map(([t, pr]) => newEffect(t, pr)) }])),
      h('h3', {}, 'Altura e formantes'),
      slider({ label: 'Altura', min: -12, max: 12, step: 0.5, unit: 'st', def: 0 }, 0, (v) => (semi = v)), slider({ label: 'Formantes', min: -12, max: 12, step: 0.5, unit: 'st', def: 0 }, 0, (v) => (form = v)),
      button('Aplicar altura e formantes', () => go('Altura alterada', { shift: { semitones: semi, formant: form } })),
      h('h3', {}, 'Limpeza de ruído'),
      slider({ label: 'Redução', min: 6, max: 36, step: 1, unit: 'dB', def: 18 }, amount, (v) => (amount = v)), slider({ label: 'Sensibilidade', min: 0.8, max: 3, step: 0.1, unit: '×', def: 1.6 }, sens, (v) => (sens = v)),
      profileBtn,
      button('Limpar ruído do trecho', () => {
        const r = range();
        // a amostra precisa estar dentro do trecho processado
        if (profile && (profile.start < r.start - 0.01 || profile.end > r.end + 0.01)) {
          const a = Math.min(r.start, profile.start), b = Math.max(r.end, profile.end); select_(a, b);
        }
        const now = range();
        go('Ruído reduzido', { denoise: { amountDb: amount, sensitivity: sens, profile: profile ? [profile.start - now.start, profile.end - now.start] : null } });
      }, { kind: 'primary' }),
      h('p', { class: 'hint' }, 'Para o melhor resultado, selecione meio segundo só de ruído, toque em “usar como amostra” e depois selecione o trecho a limpar.'));
  }

  const tool = (label, ic, fn) => button(label, fn, { icon: ic, kind: 'tool' });
  const picker = h('div', { class: 'track-picker', role: 'tablist', 'aria-label': 'Faixa em edição' });
  const paintPicker = () => picker.replaceChildren(...p().tracks.map((t) => scribble(t.name, t.color, { role: 'tab', 'aria-selected': String(t.id === trackId), onclick: () => { trackId = t.id; store.selection = { trackId, regionId: null }; viewState.selection = null; paintPicker(); paintInfo(); timeline.invalidate(); } })));

  root.append(
    picker,
    h('div', { class: 'toolbar' },
      button('', () => timeline.zoom(1.5), { icon: 'zoomIn', title: 'Aproximar' }), button('', () => timeline.zoom(1 / 1.5), { icon: 'zoomOut', title: 'Afastar' }),
      button('', () => timeline.fit(), { icon: 'fit', title: 'Ver tudo' }), button('Zoom na seleção', () => { try { const r = range(); timeline.fit(r.start, r.end); } catch (e) { fail(e); } }),
      button('Selecionar tudo', () => { const rs = track().regions; if (rs.length) select_(rs[0].start, Math.max(...rs.map((r) => r.start + r.duration))); }),
      button('Ouvir seleção', run(async (r) => { await engine.play({ from: r.start, loop: false }); const end = r.end; const watch = () => { if (engine.state !== 'playing') return; if (engine.time() >= end) { engine.pause(); engine.seek(r.start); } else requestAnimationFrame(watch); }; watch(); }), { icon: 'play' })),
    timeline.el, info,
    h('div', { class: 'tools' },
      tool('Dividir', 'split', () => { try { const s = viewState.selection; if (s?.trackId === trackId && s.end > s.start) { edit.split(trackId, s.start); } else edit.split(trackId, engine.position); } catch (e) { fail(e); } }),
      tool('Recortar', 'cut', run((r) => edit.cutRange(trackId, r.start, r.end), 'Recortado.')),
      tool('Copiar', 'copy', run((r) => edit.copyRange(trackId, r.start, r.end), 'Copiado.')),
      tool('Colar', 'paste', () => { try { edit.paste(trackId, engine.position); } catch (e) { fail(e); } }),
      tool('Apagar', 'trash', () => menu('Apagar trecho', [['Deixar o espaço vazio', 'trash', run((r) => edit.deleteRange(trackId, r.start, r.end))], ['Fechar o espaço', 'merge', run((r) => { edit.deleteRange(trackId, r.start, r.end, { ripple: true }); viewState.selection = null; })]])),
      tool('Aparar', 'fit', run((r) => edit.trimTo(trackId, r.start, r.end), 'Mantida apenas a seleção.')),
      tool('Mesclar', 'merge', heavy('Mesclando…', (r) => edit.merge(trackId, r.start, r.end))),
      tool('Fade in', 'up', run((r) => edit.fadeIn(trackId, r.start, r.end))),
      tool('Fade out', 'down', run((r) => edit.fadeOut(trackId, r.start, r.end))),
      tool('Volume', 'player', () => { try { range(); amountSheet(); } catch (e) { fail(e); } }),
      tool('Normalizar', 'mixer', async () => { try { const r = range(); const d = await edit.normalizeRange(trackId, r.start, r.end); toast(`Normalizado a −1 dB (${d >= 0 ? '+' : ''}${d.toFixed(1)} dB).`); } catch (e) { fail(e); } }),
      tool('Processar', 'fx', processSheet),
      tool('EQ da faixa', 'mixer', () => openChannel(trackId, 'eq'))));
  paintPicker(); paintInfo();
  requestAnimationFrame(() => { const rs = track().regions; if (rs.length) timeline.fit(0, Math.max(...rs.map((r) => r.start + r.duration)) * 1.02); });
  return {
    frame(t) { timeline.frame(t); },
    change(d) { if (!trackById(trackId)) { if (!p().tracks.length) return app.refresh(); trackId = p().tracks[0].id; } if (d.kind !== 'selection' && d.kind !== 'mix') paintPicker(); timeline.invalidate(); },
    destroy() { viewState.tool = prevTool; timeline.destroy(); },
  };
}
