// Mesa digital: canais, Master, envios e snapshots de mixagem.
import { h, button, menu, sheet, toast, scribble, fader, meter, fmtDb, empty, promptDialog, vibrate } from './ui.js';
import { store, commit, trackById } from './store.js';
import { openChannel } from './view-channel.js';
import { engine } from './engine.js';
import { uid } from './storage.js';
import { settings, saveSettings } from './prefs.js';

const panText = (v) => (Math.abs(v) < 0.01 ? 'C' : `${v < 0 ? 'E' : 'D'} ${Math.round(Math.abs(v) * 100)}`);

export function captureMix(p) {
  return { master: { volume: p.master.volume, effects: structuredClone(p.master.effects) }, buses: structuredClone(p.buses),
    tracks: Object.fromEntries(p.tracks.map((t) => [t.id, structuredClone({ gain: t.gain, volume: t.volume, pan: t.pan, mute: t.mute, solo: t.solo, sends: t.sends, effects: t.effects, automation: t.automation, frozen: !!t.frozen })])) };
}
export function applyMix(p, snap) {
  p.master = structuredClone(snap.master); p.buses = structuredClone(snap.buses);
  for (const t of p.tracks) {
    const s = snap.tracks[t.id];
    // faixas congeladas depois (ou antes) do snapshot mantêm o processamento para não duplicar efeitos
    if (!s) continue;
    const { frozen, effects, gain, ...rest } = structuredClone(s);
    Object.assign(t, rest);
    if (frozen === !!t.frozen) Object.assign(t, { effects, gain });
  }
}

function snapshotsSheet() {
  const s = sheet('Snapshots da mixagem');
  const list = h('div', { class: 'list' });
  const paint = () => {
    const snaps = store.project.mixSnapshots;
    list.replaceChildren(...(snaps.length ? [...snaps].reverse().map((x) => h('div', { class: 'item' }, h('div', {}, h('b', {}, x.name), h('small', {}, new Date(x.at).toLocaleString('pt-BR'))),
      button('Aplicar', () => { commit(`Snapshot ${x.name}`, (p) => applyMix(p, x.mix), { kind: 'structure' }); toast('Mixagem restaurada. Desfazer volta à anterior.'); }),
      button('', () => { commit('Apagar snapshot', (p) => (p.mixSnapshots = p.mixSnapshots.filter((y) => y.id !== x.id))); paint(); }, { icon: 'trash', title: 'Apagar snapshot', kind: 'ghost' }))) : [h('p', { class: 'hint' }, 'Guarde o estado atual da mesa para comparar versões da mixagem.')]));
  };
  s.body.append(button('Guardar mixagem atual', async () => {
    const name = await promptDialog('Nome do snapshot', `Mix ${store.project.mixSnapshots.length + 1}`);
    if (name === null) return;
    commit('Novo snapshot', (p) => p.mixSnapshots.push({ id: uid('s'), name: name || 'Mixagem', at: Date.now(), mix: captureMix(p) }));
    paint();
  }, { icon: 'save', kind: 'primary' }), list);
  paint();
}

export function mount(root, app) {
  let strips = [], ids = '';
  const board = h('div', { class: 'board' }), masterSlot = h('div', { class: 'master-slot' });
  const overview = h('div', { class: 'overview', 'aria-label': 'Ir para o canal' });

  function strip(t) {
    const isMaster = !t.id, id = t.id || 'master';
    const get = () => (isMaster ? store.project.master : trackById(id));
    const db = h('output', { class: 'db' });
    const f = fader(t.volume, (v) => { db.value = fmtDb(v); commit('Fader', () => (get().volume = v), { key: id + 'vol' }); }, `Volume ${isMaster ? 'Master' : t.name}`);
    db.value = fmtDb(t.volume);
    const meters = isMaster ? [meter('Master esquerdo'), meter('Master direito')] : [meter(`Nível de ${t.name}`)];
    const fxButton = (label, tab, types) => {
      const b = h('button', { type: 'button', class: 'proc', onclick: async () => openChannel(id, tab) }, label);
      b.dataset.types = types.join(',');
      return b;
    };
    const procs = [fxButton('EQ', 'eq', ['peq', 'eq10', 'filter']), fxButton('Comp', 'fx', ['compressor', 'limiter']), isMaster ? fxButton('Limiter', 'fx', ['limiter']) : fxButton('Gate', 'fx', ['gate']), fxButton('FX', 'fx', [])];
    let pan = null, mute = null, solo = null;
    if (!isMaster) {
      pan = h('input', { type: 'range', min: -1, max: 1, step: 0.02, value: t.pan, 'aria-label': `Panorama ${t.name}`, class: 'pan' });
      const out = h('output', { class: 'pan-val' }, panText(t.pan));
      pan.addEventListener('input', () => { let v = Number(pan.value); if (Math.abs(v) < 0.07) v = 0; out.value = panText(v); commit('Panorama', () => (get().pan = v), { key: id + 'pan' }); });
      pan.addEventListener('dblclick', () => { pan.value = 0; pan.dispatchEvent(new Event('input')); });
      pan.out = out;
      const flag = (key, label, name, cls) => h('button', { type: 'button', class: `flag ${cls}`, 'aria-label': `${name} ${t.name}`, 'aria-pressed': String(t[key]), onclick: (e) => { vibrate(); commit(name, () => (get()[key] = !get()[key])); e.currentTarget.setAttribute('aria-pressed', String(get()[key])); } }, label);
      mute = flag('mute', 'M', 'Silenciar', 'mute'); solo = flag('solo', 'S', 'Solo', 'solo');
    }
    const el = h('div', { class: `strip${isMaster ? ' master' : ''}`, 'data-id': id },
      h('div', { class: 'procs' }, procs),
      isMaster ? h('div', { class: 'pan-space' }) : h('div', { class: 'pan-box' }, pan, pan.out, button('Envios', () => openChannel(id, 'sends'), { kind: 'sends' })),
      h('div', { class: 'ms' }, isMaster ? button('Mix', snapshotsSheet, { kind: 'sends', title: 'Snapshots' }) : [mute, solo]),
      h('div', { class: 'fader-zone' }, f, h('div', { class: 'meters' }, meters)),
      db,
      scribble(isMaster ? 'MASTER' : t.name, isMaster ? '#ff8a8c' : t.color, { onclick: () => openChannel(id, isMaster ? 'eq' : 'track') }));
    const paintProcs = () => { const fx = get()?.effects || []; for (const b of procs) { const types = b.dataset.types.split(',').filter(Boolean); b.classList.toggle('on', fx.some((e) => e.enabled && (!types.length || types.includes(e.type)))); } };
    paintProcs();
    return { id, el, meters, sync() { const s = get(); if (!s) return; f.set(s.volume); db.value = fmtDb(s.volume); if (!isMaster) { pan.value = s.pan; pan.out.value = panText(s.pan); mute.setAttribute('aria-pressed', String(s.mute)); solo.setAttribute('aria-pressed', String(s.solo)); } paintProcs(); } };
  }

  function build() {
    const p = store.project;
    ids = p.tracks.map((t) => t.id + t.name + t.color).join();
    strips = [...p.tracks.map(strip), strip({ volume: p.master.volume })];
    board.replaceChildren(...(p.tracks.length ? strips.slice(0, -1).map((s) => s.el) : [empty('A mesa está vazia', 'Cada faixa do projeto vira um canal aqui.', button('Adicionar faixas', () => app.go('pistas'), { icon: 'plus', kind: 'primary' }))]));
    masterSlot.replaceChildren(strips[strips.length - 1].el);
    overview.replaceChildren(...p.tracks.map((t, i) => h('button', { type: 'button', style: `--tape:${t.color}`, 'aria-label': `Ir para ${t.name}`, onclick: () => strips[i].el.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' }) }, String(i + 1))));
  }

  const compact = button('Compacta', async () => { await saveSettings({ compactMixer: !settings.compactMixer }); desk.classList.toggle('compact', settings.compactMixer); compact.setAttribute('aria-pressed', String(settings.compactMixer)); }, { pressed: settings.compactMixer });
  const desk = h('div', { class: `desk-surface${settings.compactMixer ? ' compact' : ''}` }, board, masterSlot);
  root.append(h('div', { class: 'toolbar' }, compact, button('Snapshots', snapshotsSheet, { icon: 'save' }),
    button('Mais', () => menu('Mesa', [['Zerar todos os solos', 'close', () => { commit('Zerar solos', (p) => p.tracks.forEach((t) => (t.solo = false)), { kind: 'structure' }); }], ['Reativar todos os canais', 'check', () => commit('Reativar canais', (p) => p.tracks.forEach((t) => (t.mute = false)), { kind: 'structure' })], ['Faders em 0 dB', 'mixer', () => commit('Faders em 0 dB', (p) => p.tracks.forEach((t) => (t.volume = 0)), { kind: 'structure' })]]), { icon: 'more' }), overview), desk);
  build();
  return {
    frame() {
      const playing = engine.state === 'playing', quiet = { peak: -90, rms: -90 };
      for (const s of strips) {
        if (s.id === 'master') s.meters.forEach((m, i) => m.update(playing ? engine.level(engine.mix?.masterAnalysers[i]) : quiet));
        else s.meters[0].update(playing ? engine.level(engine.mix?.channels.get(s.id)?.analyser) : quiet);
      }
    },
    change(d) {
      if (d.kind === 'selection') return;
      if (store.project.tracks.map((t) => t.id + t.name + t.color).join() !== ids) build();
      else strips.forEach((s) => s.sync());
    },
  };
}
