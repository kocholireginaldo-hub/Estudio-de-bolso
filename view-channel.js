// Painel do canal: equalizador visual, cadeia de efeitos, envios e propriedades da faixa.
import { h, button, sheet, slider, select, field, toggle, segmented, toast, fail, task, confirmDialog, promptDialog, menu, canvas2d, scribble, icon, pickFiles } from './ui.js';
import { store, commit, trackById, on, TRACK_TYPES, duplicateTrack, removeTrack, moveTrack, addMediaToProject } from './store.js';
import { EFFECTS, newEffect, defaults, eqResponse, GEQ_FREQS } from './effects.js';
import { PRESETS } from './presets.js';
import { engine } from './engine.js';
import { kv, media } from './storage.js';
import { recorder } from './recorder.js';
import * as edit from './edit.js';
import { AUDIO_ACCEPT } from './project-io.js';
import { clamp } from './dsp.js';

const target = (id, p = store.project) => (id === 'master' ? p?.master : trackById(id, p));
const chainOf = (id) => target(id)?.effects || [];

export function setParam(channelId, fxId, k, v) {
  commit('Ajustar efeito', (p) => { const e = target(channelId, p).effects.find((x) => x.id === fxId); if (e) e.params[k] = v; }, { key: fxId + k });
}

/** Garante um efeito na cadeia; equalizadores entram no começo. */
function ensure(channelId, type) {
  let e = chainOf(channelId).find((x) => x.type === type);
  if (e) return e;
  e = newEffect(type);
  commit(`Adicionar ${EFFECTS[type].name}`, (p) => { const list = target(channelId, p).effects; type === 'peq' || type === 'eq10' ? list.unshift(e) : list.push(e); }, { kind: 'structure' });
  return e;
}

export function applyPreset(channelId, preset, onlyEq = false) {
  commit('Aplicar preset', (p) => {
    const t = target(channelId, p);
    const made = preset.filter(([type]) => !onlyEq || type === 'peq').map(([type, params]) => newEffect(type, params));
    if (onlyEq) { const first = made[0]; const i = t.effects.findIndex((e) => e.type === 'peq'); if (!first) { if (i >= 0) t.effects.splice(i, 1); } else if (i >= 0) t.effects[i] = first; else t.effects.unshift(first); }
    else t.effects = made;
  }, { kind: 'structure' });
}

function presetsSheet(channelId) {
  const s = sheet('Presets');
  const render = async () => {
    const user = await kv.get('userPresets', []);
    const group = (name, entries) => h('section', {}, h('h3', {}, name), h('div', { class: 'chips' }, entries.map(([label, preset, idx]) => h('button', {
      type: 'button', class: 'chip', onclick: () => menu(label, [
        ['Aplicar cadeia completa', 'fx', () => { applyPreset(channelId, preset); toast(`Preset “${label}” aplicado.`); s.close(); }],
        ['Aplicar só o equalizador', 'mixer', () => { applyPreset(channelId, preset, true); toast('Equalizador do preset aplicado.'); s.close(); }],
        idx !== undefined ? ['Apagar este preset', 'trash', async () => { user.splice(idx, 1); await kv.set('userPresets', user); render(); }, 'danger'] : null,
      ]),
    }, label))));
    s.body.replaceChildren(
      h('p', { class: 'hint' }, 'São pontos de partida: ajuste de ouvido conforme a voz, o instrumento, o microfone e a sala.'),
      button('Salvar a cadeia atual como preset', async () => {
        if (!chainOf(channelId).length) return toast('A cadeia está vazia.');
        const name = await promptDialog('Nome do preset');
        if (!name) return;
        user.push({ name, chain: chainOf(channelId).map((e) => [e.type, { ...e.params }]) }); await kv.set('userPresets', user); render();
      }, { icon: 'save' }),
      ...(user.length ? [group('Meus presets', user.map((u, i) => [u.name, u.chain, i]))] : []),
      ...Object.entries(PRESETS).filter(([g]) => (channelId === 'master') === (g === 'Master')).concat(channelId === 'master' ? [] : [['Master', PRESETS.Master]]).map(([g, set]) => group(g, Object.entries(set))));
  };
  render().catch(fail);
}

/* ---------- Equalizador ---------- */
const NODES = [
  ['hp', 'Passa-alta', 'hpFreq', null, null], ['ls', 'Grave', 'lsFreq', 'lsGain', null], ['p1', 'Banda 1', 'p1Freq', 'p1Gain', 'p1Q'], ['p2', 'Banda 2', 'p2Freq', 'p2Gain', 'p2Q'],
  ['p3', 'Banda 3', 'p3Freq', 'p3Gain', 'p3Q'], ['hs', 'Agudo', 'hsFreq', 'hsGain', null], ['lp', 'Passa-baixa', 'lpFreq', null, null],
];
const FMIN = 20, FMAX = 20000, GMAX = 18;

function eqTab(channelId, state) {
  const wrap = h('div', { class: 'eq' }), canvas = h('canvas', { class: 'eq-graph', 'aria-label': 'Curva de equalização e analisador de espectro. Arraste os pontos para ajustar.' });
  const controls = h('div', { class: 'eq-controls' });
  let W = 340, H = 210, dragging = null;
  const freqs = new Float32Array(180).map((_, i) => FMIN * Math.pow(FMAX / FMIN, i / 179));
  const fx = (f) => (Math.log(f / FMIN) / Math.log(FMAX / FMIN)) * W, fy = (g) => H / 2 - (g / GMAX) * (H / 2 - 12);
  const peq = () => chainOf(channelId).find((e) => e.type === 'peq');
  const geq = () => chainOf(channelId).find((e) => e.type === 'eq10');
  let curve = null, curveKey = '';

  function draw() {
    if (!canvas.isConnected) return;
    W = wrap.clientWidth || 340;
    const g = canvas2d(canvas, W, H);
    g.fillStyle = '#12161b'; g.fillRect(0, 0, W, H);
    const an = channelId === 'master' ? engine.mix?.spectrum : engine.mix?.channels.get(channelId)?.spectrum;
    if (an && (engine.state === 'playing' || recorder.state !== 'idle')) {
      const data = (an.specData ||= new Float32Array(an.frequencyBinCount));
      an.getFloatFrequencyData(data);
      const nyq = engine.ctx.sampleRate / 2;
      g.fillStyle = 'rgba(67,209,122,.28)'; g.beginPath(); g.moveTo(0, H);
      for (let px = 0; px <= W; px += 3) {
        const a = Math.floor((FMIN * Math.pow(FMAX / FMIN, px / W) / nyq) * data.length), b = Math.max(a + 1, Math.floor((FMIN * Math.pow(FMAX / FMIN, (px + 3) / W) / nyq) * data.length));
        let m = -140; for (let i = a; i < b && i < data.length; i++) m = Math.max(m, data[i]);
        g.lineTo(px, H - clamp((m + 100) / 85, 0, 1) * H);
      }
      g.lineTo(W, H); g.fill();
    }
    g.strokeStyle = 'rgba(255,255,255,.09)'; g.fillStyle = '#7d8897'; g.font = '10px Fira, sans-serif'; g.lineWidth = 1;
    for (const f of [50, 100, 200, 500, 1000, 2000, 5000, 10000]) { g.beginPath(); g.moveTo(fx(f), 0); g.lineTo(fx(f), H); g.stroke(); g.fillText(f >= 1000 ? f / 1000 + 'k' : f, fx(f) + 2, H - 3); }
    for (const d of [-12, -6, 0, 6, 12]) { g.beginPath(); g.moveTo(0, fy(d)); g.lineTo(W, fy(d)); g.stroke(); g.fillText((d > 0 ? '+' : '') + d, 2, fy(d) - 2); }
    const key = JSON.stringify(chainOf(channelId));
    if (key !== curveKey) { curveKey = key; curve = eqResponse(chainOf(channelId), freqs); }
    g.strokeStyle = '#54c7fc'; g.lineWidth = 2.4; g.beginPath();
    curve.forEach((v, i) => { const y = clamp(fy(v), -4, H + 4); i ? g.lineTo((i / 179) * W, y) : g.moveTo(0, y); }); g.stroke();
    const e = peq();
    if (state.eqMode === 'peq') for (const [id, , fk, gk] of NODES) {
      const params = e?.params || defaults('peq');
      const off = (id === 'hp' && !params.hpOn) || (id === 'lp' && !params.lpOn);
      const px = fx(params[fk]), py = fy(gk ? params[gk] : 0);
      g.globalAlpha = off ? 0.4 : 1; g.beginPath(); g.arc(px, py, state.band === id ? 11 : 8, 0, 7); g.fillStyle = state.band === id ? '#fff' : '#54c7fc'; g.fill();
      g.fillStyle = '#12161b'; g.font = '700 10px Fira, sans-serif'; g.textAlign = 'center'; g.fillText({ hp: 'H', ls: 'G', p1: '1', p2: '2', p3: '3', hs: 'A', lp: 'L' }[id], px, py + 3.5); g.textAlign = 'left'; g.globalAlpha = 1;
    }
  }

  canvas.addEventListener('pointerdown', (ev) => {
    if (state.eqMode !== 'peq') return;
    const r = canvas.getBoundingClientRect(), px = ev.clientX - r.left, py = ev.clientY - r.top;
    const params = peq()?.params || defaults('peq');
    let best = null, d = 34;
    for (const n of NODES) { const dist = Math.hypot(fx(params[n[2]]) - px, fy(n[3] ? params[n[3]] : 0) - py); if (dist < d) { d = dist; best = n; } }
    if (!best) return;
    ev.preventDefault(); canvas.setPointerCapture(ev.pointerId);
    state.band = best[0]; dragging = { n: best, x: ev.clientX, y: ev.clientY }; paintControls();
  });
  canvas.addEventListener('pointermove', (ev) => {
    if (!dragging || Math.hypot(ev.clientX - dragging.x, ev.clientY - dragging.y) < 3) return;
    const r = canvas.getBoundingClientRect(), px = ev.clientX - r.left, py = ev.clientY - r.top;
    const e = ensure(channelId, 'peq'), [id, , fk, gk] = dragging.n, spec = (k) => EFFECTS.peq.params.find((s) => s.k === k);
    setParam(channelId, e.id, fk, Math.round(clamp(FMIN * Math.pow(FMAX / FMIN, px / W), spec(fk).min, spec(fk).max)));
    if (gk) setParam2(e.id, gk, Math.round(clamp(((H / 2 - py) / (H / 2 - 12)) * GMAX, spec(gk).min, spec(gk).max) * 2) / 2);
    if (id === 'hp') setParam2(e.id, 'hpOn', true);
    if (id === 'lp') setParam2(e.id, 'lpOn', true);
  });
  const setParam2 = (fxId, k, v) => commit('Ajustar efeito', (p) => { const e = target(channelId, p).effects.find((x) => x.id === fxId); if (e) e.params[k] = v; }, { key: null, history: false });
  const up = () => { if (dragging) { dragging = null; paintControls(); } };
  canvas.addEventListener('pointerup', up); canvas.addEventListener('pointercancel', up);

  function paintControls() {
    const type = state.eqMode, e = chainOf(channelId).find((x) => x.type === type), params = e?.params || defaults(type);
    const set = (k, v) => { const f = ensure(channelId, type); setParam(channelId, f.id, k, v); };
    if (type === 'eq10') {
      controls.replaceChildren(h('div', { class: 'geq' }, GEQ_FREQS.map((f, i) => {
        const input = h('input', { type: 'range', min: -12, max: 12, step: 0.5, value: params['b' + i], orient: 'vertical', 'aria-label': `${f} Hz` }), out = h('output', {}, params['b' + i]);
        input.addEventListener('input', () => { out.textContent = input.value; set('b' + i, Number(input.value)); });
        return h('label', {}, out, input, h('span', {}, f >= 1000 ? f / 1000 + 'k' : f));
      })));
    } else {
      const [id, label, fk, gk, qk] = NODES.find((n) => n[0] === state.band);
      const spec = (k) => EFFECTS.peq.params.find((s) => s.k === k);
      controls.replaceChildren(
        segmented(NODES.map((n) => [n[0], { hp: 'PA', ls: 'Grave', p1: '1', p2: '2', p3: '3', hs: 'Agudo', lp: 'PB' }[n[0]]]), state.band, (v) => { state.band = v; paintControls(); }, 'Banda'),
        id === 'hp' || id === 'lp' ? toggle(`${label} ligado`, params[id + 'On'], (v) => set(id + 'On', v)) : '',
        slider({ ...spec(fk), label: 'Frequência' }, params[fk], (v) => set(fk, v)),
        gk ? slider({ ...spec(gk), label: 'Ganho' }, params[gk], (v) => set(gk, v)) : '',
        qk ? slider({ ...spec(qk), label: 'Q (largura)', log: true }, params[qk], (v) => set(qk, v)) : '',
        id === 'hp' ? field('Inclinação', select(spec('hpSlope').options, params.hpSlope, (v) => set('hpSlope', v))) : '');
    }
  }

  const bar = h('div', { class: 'row wrap eq-bar' });
  function paintBar() {
    const e = chainOf(channelId).find((x) => x.type === state.eqMode);
    bar.replaceChildren(
      button('Presets', () => presetsSheet(channelId), { icon: 'star' }),
      button(e && !e.enabled ? 'EQ desligado' : 'Comparar sem EQ', () => { const f = ensure(channelId, state.eqMode); commit('Ligar/desligar EQ', (p) => { const x = target(channelId, p).effects.find((y) => y.id === f.id); x.enabled = !x.enabled; }, { kind: 'structure' }); }, { pressed: !!e && !e.enabled }),
      button(`A/B: ${e?.slot || 'A'}`, () => { const f = ensure(channelId, state.eqMode); commit('Alternar A/B', (p) => { const x = target(channelId, p).effects.find((y) => y.id === f.id); const other = x.alt || { ...x.params }; x.alt = { ...x.params }; x.params = other; x.slot = x.slot === 'B' ? 'A' : 'B'; }, { kind: 'structure' }); }, { title: 'Alterna entre dois ajustes deste equalizador' }),
      button('Zerar', () => { const f = ensure(channelId, state.eqMode); commit('Zerar EQ', (p) => { target(channelId, p).effects.find((y) => y.id === f.id).params = defaults(f.type); }, { kind: 'structure' }); }, { kind: 'ghost' }));
  }
  wrap.append(segmented([['peq', 'Paramétrico'], ['eq10', 'Gráfico 10 bandas']], state.eqMode, (v) => { state.eqMode = v; paintBar(); paintControls(); }, 'Tipo de equalizador'), canvas, bar, controls);
  paintBar(); paintControls();
  return { el: wrap, frame: draw, sync: () => { paintBar(); const a = document.activeElement; if (!dragging && !(a?.type === 'range' && controls.contains(a))) paintControls(); } };
}

/* ---------- Cadeia de efeitos ---------- */
function addEffectSheet(channelId) {
  const s = sheet('Adicionar efeito');
  const groups = {};
  for (const [id, e] of Object.entries(EFFECTS)) (groups[e.group] ||= []).push([id, e.name]);
  s.body.append(...Object.entries(groups).map(([g, list]) => h('section', {}, h('h3', {}, g), h('div', { class: 'chips' }, list.map(([id, name]) =>
    h('button', { type: 'button', class: 'chip', onclick: () => { const e = newEffect(id); commit(`Adicionar ${name}`, (p) => target(channelId, p).effects.push(e), { kind: 'structure' }); s.close(); } }, name))))));
}

function effectsTab(channelId, state) {
  const el = h('div', { class: 'fx-chain' });
  let meters = [];
  const edit_ = (label, fn) => commit(label, (p) => fn(target(channelId, p).effects), { kind: 'structure' });
  function sync() {
    meters = [];
    const list = chainOf(channelId);
    el.replaceChildren(
      h('div', { class: 'row wrap' }, button('Adicionar efeito', () => addEffectSheet(channelId), { icon: 'plus', kind: 'primary' }), button('Presets', () => presetsSheet(channelId), { icon: 'star' })),
      h('p', { class: 'hint' }, list.length ? 'O sinal passa de cima para baixo.' : 'Sem efeitos: o sinal passa direto. Adicione um efeito ou escolha um preset.'),
      ...list.map((e, i) => {
        const def = EFFECTS[e.type], open = state.open === e.id;
        const gr = ['compressor', 'limiter', 'gate', 'deesser'].includes(e.type) ? h('span', { class: 'gr', title: 'Redução de ganho' }, h('i')) : null;
        if (gr) meters.push([e.id, gr]);
        return h('article', { class: `fx${e.enabled ? '' : ' off'}` },
          h('header', {},
            h('input', { type: 'checkbox', checked: e.enabled, 'aria-label': `Ligar ${def.name}`, onchange: (ev) => edit_('Ligar efeito', (l) => (l[i].enabled = ev.target.checked)) }),
            h('button', { type: 'button', class: 'fx-name', 'aria-expanded': String(open), onclick: () => { state.open = open ? null : e.id; sync(); } }, def.name, icon(open ? 'up' : 'down')),
            gr,
            button('', () => edit_('Reordenar', (l) => l.splice(i - 1, 0, l.splice(i, 1)[0])), { icon: 'up', title: 'Mover para antes', disabled: i === 0, kind: 'ghost' }),
            button('', () => edit_('Reordenar', (l) => l.splice(i + 1, 0, l.splice(i, 1)[0])), { icon: 'down', title: 'Mover para depois', disabled: i === list.length - 1, kind: 'ghost' }),
            button('', () => edit_('Remover efeito', (l) => l.splice(i, 1)), { icon: 'trash', title: `Remover ${def.name}`, kind: 'ghost' })),
          open ? h('div', { class: 'fx-params' }, def.params.map((s) => {
            const v = e.params[s.k] ?? s.def;
            if (s.type === 'bool') return toggle(s.label, v, (x) => setParam(channelId, e.id, s.k, x));
            if (s.type === 'select') return field(s.label, select(s.options, v, (x) => setParam(channelId, e.id, s.k, x), s.label));
            return slider(s, v, (x) => setParam(channelId, e.id, s.k, x));
          }), e.type === 'denoise' ? h('p', { class: 'hint' }, 'Para ruído constante, a limpeza por trecho no Editor (com amostra de ruído) costuma soar melhor.') : '') : '');
      }));
  }
  sync();
  return { el, sync, frame() {
    const chain = channelId === 'master' ? engine.mix?.master.chain : engine.mix?.channels.get(channelId)?.chain;
    for (const [id, m] of meters) { const u = chain?.items.find((x) => x.id === id)?.unit; m.firstChild.style.width = `${engine.state === 'playing' ? clamp((u?.reduction || 0) / 20, 0, 1) * 100 : 0}%`; }
  } };
}

function sendsTab(channelId) {
  const el = h('div', { class: 'stack' });
  const t = target(channelId);
  const send = (k, label) => slider({ label, min: -60, max: 6, step: 0.5, unit: 'dB', def: -60, format: (v) => (v <= -60 ? 'desligado' : `${v} dB`) }, t.sends[k], (v) => commit('Envio', (p) => (target(channelId, p).sends[k] = v), { key: channelId + 'send' + k }));
  const bus = (k, label) => h('section', {}, h('h3', {}, label),
    slider({ label: 'Retorno', min: -24, max: 12, step: 0.5, unit: 'dB', def: 0 }, store.project.buses[k].level, (v) => commit('Retorno', (p) => (p.buses[k].level = v), { key: 'bus' + k })),
    EFFECTS[k].params.filter((s) => s.k !== 'mix').map((s) => slider(s, store.project.buses[k].params[s.k] ?? s.def, (v) => commit('Bus', (p) => (p.buses[k].params[s.k] = v), { key: 'busp' + k + s.k }))));
  el.append(h('p', { class: 'hint' }, 'Envie parte da faixa para um reverb ou delay compartilhado pelo projeto.'), send('reverb', 'Envio p/ reverb'), send('delay', 'Envio p/ delay'), bus('reverb', 'Bus de reverb'), bus('delay', 'Bus de delay'));
  return { el };
}

export function importIntoTrack(trackId) {
  pickFiles(AUDIO_ACCEPT, false).then((files) => files[0] && task('Importando…', async () => {
    const m = await media.importFile(files[0]);
    const at = trackById(trackId).regions.length ? engine.position : 0;
    await addMediaToProject(m.id, { trackId, start: at });
  }));
}

function trackTab(channelId, close) {
  const el = h('div', { class: 'stack' });
  const t = target(channelId);
  const set = (label, fn, kind = 'structure') => commit(label, (p) => fn(trackById(channelId, p)), { kind });
  const channels = recorder.input?.channels || 2;
  const others = store.project.tracks.filter((x) => x.id !== t.id && x.regions.length);
  el.append(
    field('Nome', h('input', { class: 'text', value: t.name, maxLength: 60, onchange: (e) => set('Renomear faixa', (x) => (x.name = e.target.value.trim() || x.name)) })),
    h('div', { class: 'grid2' },
      field('Tipo', select(Object.entries(TRACK_TYPES).map(([k, v]) => [k, v[0]]), t.type, (v) => set('Tipo de faixa', (x) => { x.type = v; x.color = TRACK_TYPES[v][1]; }), 'Tipo')),
      field('Subtipo (livre)', h('input', { class: 'text', value: t.subtype, maxLength: 40, placeholder: 'ex.: tenor, nylon', onchange: (e) => set('Subtipo', (x) => (x.subtype = e.target.value.trim())) }))),
    field('Entrada física', select([[0, 'Entrada 1 (microfone)'], ...Array.from({ length: channels - 1 }, (_, i) => [i + 1, `Entrada ${i + 2}`]), [-1, 'Estéreo (1 + 2)']], t.input, (v) => set('Entrada', (x) => (x.input = v)), 'Entrada'),
      recorder.input ? `${recorder.input.label}: ${recorder.input.channels} canal(is).` : 'O número real de canais aparece depois que o microfone é aberto.'),
    slider({ label: 'Ganho de canal', min: -24, max: 36, step: 0.5, unit: 'dB', def: 0 }, t.gain, (v) => commit('Ganho', (p) => (trackById(channelId, p).gain = v), { key: channelId + 'gain' })),
    field('Cor da fita', h('div', { class: 'swatches' }, [...new Set(Object.values(TRACK_TYPES).map((v) => v[1]))].map((c) => h('button', { type: 'button', style: `--tape:${c}`, 'aria-label': 'Cor ' + c, 'aria-pressed': String(c === t.color), onclick: (e) => { set('Cor', (x) => (x.color = c)); for (const b of e.target.parentNode.children) b.setAttribute('aria-pressed', String(b === e.target)); } })))),
    h('h3', {}, 'Ações'),
    h('div', { class: 'menu' },
      button('Importar áudio nesta faixa', () => importIntoTrack(channelId), { icon: 'upload' }),
      t.frozen ? button('Descongelar faixa', () => { edit.unfreeze(channelId); close(); }, { icon: 'freeze' }) : button('Congelar faixa (renderizar efeitos)', () => task('Congelando faixa…', async () => { await edit.freeze(channelId); toast('Faixa congelada. Os originais foram mantidos.'); close(); }), { icon: 'freeze' }),
      others.length ? button('Abaixar sob uma voz (ducking)', () => menu('Qual faixa é a voz?', others.map((v) => [v.name, 'mic', async () => { const n = await edit.duck(channelId, v.id); toast(`Automação criada em ${n} trecho(s) de fala.`); }])), { icon: 'voice' }) : null,
      t.automation.length ? button('Remover automação de volume', () => { set('Remover automação', (x) => (x.automation = [])); close(); }, { icon: 'close' }) : null,
      button('Duplicar faixa', () => { duplicateTrack(channelId); close(); }, { icon: 'copy' }),
      button('Mover para cima', () => moveTrack(channelId, -1), { icon: 'up' }), button('Mover para baixo', () => moveTrack(channelId, 1), { icon: 'down' }),
      button('Remover faixa', async () => { if (await confirmDialog(`Remover a faixa “${t.name}”? As gravações continuam na Biblioteca e você pode desfazer.`, { ok: 'Remover faixa', danger: true })) { removeTrack(channelId); close(); } }, { icon: 'trash', kind: 'danger' })));
  return { el };
}

export function openChannel(channelId, tab = 'eq') {
  const t = target(channelId);
  if (!t) return;
  const state = { tab: channelId === 'master' && (tab === 'track' || tab === 'sends') ? 'eq' : tab, band: 'p2', eqMode: chainOf(channelId).some((e) => e.type === 'eq10') && !chainOf(channelId).some((e) => e.type === 'peq') ? 'eq10' : 'peq', open: null };
  let current = null, raf = 0, off = null;
  const s = sheet(channelId === 'master' ? 'Canal Master' : t.name, { wide: true, onClose: () => { cancelAnimationFrame(raf); off?.(); } });
  const content = h('div', { class: 'stack' });
  const show = () => {
    const make = { eq: () => eqTab(channelId, state), fx: () => effectsTab(channelId, state), sends: () => sendsTab(channelId), track: () => trackTab(channelId, s.close) };
    current = make[state.tab](); content.replaceChildren(current.el);
  };
  const tabs = [['eq', 'Equalizador'], ['fx', 'Efeitos'], ...(channelId === 'master' ? [] : [['sends', 'Envios'], ['track', 'Faixa']])];
  s.body.append(...(channelId === 'master' ? [] : [h('div', {}, scribble(t.name, t.color))]), segmented(tabs, state.tab, (v) => { state.tab = v; show(); }, 'Seção'), content);
  show();
  off = on('change', (d) => {
    const now = target(channelId);
    if (!now) return s.close();
    if (channelId !== 'master') { s.title(now.name); const tape = s.body.querySelector('.scribble'); tape.textContent = now.name; tape.style.setProperty('--tape', now.color); }
    if (d.kind === 'structure' || d.kind === 'history') current.sync?.();
  });
  const loop = () => { current?.frame?.(); raf = requestAnimationFrame(loop); };
  loop();
}
