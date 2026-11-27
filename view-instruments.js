// Instrumentos virtuais: teclado multitoque e bateria. A performance vira uma nova faixa.
import { h, button, toast, fail, task, select, field, slider, toggle, segmented, vibrate, fmtTime } from './ui.js';
import { addMediaToProject, projectDuration } from './store.js';
import { media } from './storage.js';
import { engine } from './engine.js';
import { INSTRUMENTS, DRUMS, playNote, drumBuffer, playBuffer } from './synth.js';
import { channelsOf } from './jobs.js';

const prefs = { tab: 'keys', instrument: 'piano', octave: 4, sustain: false, volume: 0, along: false };
const NAMES = ['Dó', 'Dó#', 'Ré', 'Ré#', 'Mi', 'Fá', 'Fá#', 'Sol', 'Sol#', 'Lá', 'Lá#', 'Si'];
const KEYMAP = 'awsedftgyhujkolp;';
const KIT = [['crash', 14, 16, 24], ['hat', 12, 52, 22], ['openhat', 8, 80, 15], ['tomhi', 38, 24, 22], ['tommid', 62, 24, 22], ['ride', 86, 20, 25], ['snare', 33, 58, 25], ['kick', 55, 70, 31], ['tomlo', 79, 58, 26], ['rim', 28, 85, 14], ['cowbell', 80, 85, 14], ['clap', 94, 82, 12]];

export async function renderPerformance(events, { sampleRate = 48000, gainDb = 0 } = {}) {
  if (!events.length) throw new Error('Nenhuma nota foi tocada.');
  const end = Math.max(...events.map((e) => e.t + (e.dur || 0))) + 3.5;
  if (end > 900) throw new Error('A performance passou de 15 minutos.');
  const ctx = new OfflineAudioContext(2, Math.ceil(end * sampleRate), sampleRate);
  const out = ctx.createGain(); out.gain.value = Math.pow(10, gainDb / 20); out.connect(ctx.destination);
  for (const e of events) {
    if (e.drum) playBuffer(ctx, out, drumBuffer(sampleRate, e.drum), e.t, { velocity: e.velocity });
    else playNote(ctx, out, e.instrument, e.midi, e.velocity, e.t).release(e.t + e.dur);
  }
  return ctx.startRendering();
}

export function mount(root, app) {
  let out = null, take = null;
  const voices = new Map(); // id do toque -> { voice, midi, event }
  const sustained = new Set();

  async function audio() {
    const ctx = await engine.ensure();
    if (!out || out.context !== ctx) { out = ctx.createGain(); out.connect(ctx.destination); }
    out.gain.value = Math.pow(10, prefs.volume / 20);
    return ctx;
  }
  const clock = () => { const c = engine.ctx; return c.currentTime - (take?.along ? c.outputLatency || c.baseLatency || 0 : 0) - take.t0; };

  function noteOn(id, midi, velocity) {
    noteOff(id);
    const entry = { midi, voice: null, event: null, dead: false };
    voices.set(id, entry); paintKey(midi, true); vibrate(5);
    const go = () => {
      if (entry.dead) return;
      entry.voice = playNote(engine.ctx, out, prefs.instrument, midi, velocity);
      if (take) { entry.event = { t: Math.max(0, clock()), dur: 0.1, midi, velocity, instrument: prefs.instrument }; take.events.push(entry.event); }
    };
    engine.ctx?.state === 'running' && out ? go() : audio().then(go).catch(fail);
  }
  function finish(entry) { if (entry.event && take) entry.event.dur = Math.max(0.05, clock() - entry.event.t); entry.voice?.release(); }
  function noteOff(id) {
    const e = voices.get(id);
    if (!e) return;
    voices.delete(id); paintKey(e.midi, false);
    if (prefs.sustain) return sustained.add(e);
    e.dead = !e.voice; finish(e);
  }
  const releaseSustain = () => { sustained.forEach(finish); sustained.clear(); };
  function drum(id, velocity = 0.85) {
    vibrate(8);
    audio().then((ctx) => { playBuffer(ctx, out, drumBuffer(ctx.sampleRate, id), ctx.currentTime, { velocity }); if (take) take.events.push({ t: Math.max(0, clock()), drum: id, velocity, dur: 0.4 }); }).catch(fail);
  }

  /* ---------- Teclado ---------- */
  const keyboard = h('div', { class: 'keyboard', role: 'group', 'aria-label': 'Teclado' });
  const paintKey = (midi, on) => keyboard.querySelector(`[data-midi="${midi}"]`)?.classList.toggle('down', on);
  function buildKeys() {
    const wide = window.innerWidth > 700, count = wide ? 36 : window.innerWidth > window.innerHeight ? 24 : 12, base = 12 * (prefs.octave + 1);
    const whites = [], blacks = [];
    let w = 0;
    for (let i = 0; i <= count; i++) {
      const midi = base + i, black = NAMES[midi % 12].includes('#');
      const el = h('div', { class: `key ${black ? 'black' : 'white'}`, 'data-midi': midi, role: 'button', tabIndex: 0, 'aria-label': NAMES[midi % 12] + (Math.floor(midi / 12) - 1) }, midi % 12 === 0 ? h('span', {}, `Dó${Math.floor(midi / 12) - 1}`) : '');
      el.addEventListener('keydown', (e) => { if ((e.key === 'Enter' || e.key === ' ') && !e.repeat) { e.preventDefault(); noteOn('kb' + midi, midi, 0.8); } });
      el.addEventListener('keyup', () => noteOff('kb' + midi));
      if (black) { el.style.setProperty('--at', w); blacks.push(el); } else { whites.push(el); w++; }
    }
    keyboard.style.setProperty('--whites', w);
    keyboard.replaceChildren(...whites, ...blacks);
  }
  const keyAt = (e) => document.elementFromPoint(e.clientX, e.clientY)?.closest('.key');
  const velocityOf = (e, el) => { const r = el.getBoundingClientRect(); return Math.min(1, Math.max(0.35, 0.4 + ((e.clientY - r.top) / r.height) * 0.65)); };
  keyboard.addEventListener('pointerdown', (e) => { const k = keyAt(e); if (!k) return; e.preventDefault(); k.releasePointerCapture?.(e.pointerId); noteOn(e.pointerId, Number(k.dataset.midi), velocityOf(e, k)); });
  keyboard.addEventListener('pointermove', (e) => { const v = voices.get(e.pointerId); if (!v) return; const k = keyAt(e); if (k && Number(k.dataset.midi) !== v.midi) noteOn(e.pointerId, Number(k.dataset.midi), velocityOf(e, k)); });
  const upAll = (e) => noteOff(e.pointerId);
  window.addEventListener('pointerup', upAll); window.addEventListener('pointercancel', upAll);
  const kdown = (e) => { if (e.repeat || e.target.closest('input, select, dialog') || prefs.tab !== 'keys') return; const i = KEYMAP.indexOf(e.key.toLowerCase()); if (i >= 0) noteOn('k' + i, 12 * (prefs.octave + 1) + i, 0.8); };
  const kup = (e) => { const i = KEYMAP.indexOf(e.key.toLowerCase()); if (i >= 0) noteOff('k' + i); };
  window.addEventListener('keydown', kdown); window.addEventListener('keyup', kup);

  /* ---------- Bateria ---------- */
  const kit = h('div', { class: 'kit', role: 'group', 'aria-label': 'Bateria virtual' }, KIT.map(([id, x, y, size]) => {
    const cymbal = ['crash', 'hat', 'openhat', 'ride'].includes(id);
    const el = h('button', { type: 'button', class: `drum${cymbal ? ' cymbal' : ''}`, style: `left:${x}%;top:${y}%;width:${size}%` }, h('span', {}, DRUMS[id][0]));
    el.addEventListener('pointerdown', (e) => { e.preventDefault(); const r = el.getBoundingClientRect(), d = Math.hypot(e.clientX - r.left - r.width / 2, e.clientY - r.top - r.height / 2) / (r.width / 2); el.classList.add('hit'); setTimeout(() => el.classList.remove('hit'), 110); drum(id, Math.max(0.45, 1 - d * 0.45)); });
    el.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); drum(id); } });
    return el;
  }));

  /* ---------- Gravação da performance ---------- */
  const recBar = h('div', { class: 'toolbar perf' }), clockOut = h('output', {});
  function paintRec() {
    recBar.replaceChildren(
      take ? button('Parar e criar faixa', stopTake, { icon: 'stop', kind: 'record' }) : button('Gravar performance', startTake, { icon: 'record', kind: 'record' }),
      take ? button('Descartar', () => { take = null; engine.pause(); paintRec(); }, { icon: 'close' }) : '',
      clockOut);
    if (!take) clockOut.value = '';
  }
  async function startTake() {
    try {
      const ctx = await audio();
      const from = engine.position, along = prefs.along && projectDuration() > 0;
      let t0 = ctx.currentTime;
      if (along) t0 = await engine.play({ from, loop: false });
      take = { events: [], t0, along, start: along ? from : engine.position };
      paintRec();
    } catch (e) { fail(e); }
  }
  async function stopTake() {
    [...voices.keys()].forEach((k) => { const e = voices.get(k); voices.delete(k); paintKey(e.midi, false); finish(e); });
    releaseSustain();
    const t = take; take = null; paintRec();
    if (t.along) engine.pause();
    if (!t.events.length) return toast('Nenhuma nota foi tocada.');
    await task('Criando a faixa…', async () => {
      const buf = await renderPerformance(t.events, { gainDb: prefs.volume });
      const drums = t.events.every((e) => e.drum), name = drums ? 'Bateria virtual' : INSTRUMENTS[t.events.find((e) => !e.drum).instrument].name;
      const m = await media.createPcm({ name: `${name} — ${new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}`, channels: channelsOf(buf), sampleRate: buf.sampleRate, category: 'Gravações', origin: 'instrument' });
      await addMediaToProject(m.id, { start: t.start, type: drums ? 'bateria' : INSTRUMENTS[t.events.find((e) => !e.drum).instrument].trackType, name });
      engine.position = t.start;
      toast('Performance gravada em uma nova faixa.');
    });
  }

  const oct = h('output', { class: 'octave' }, String(prefs.octave));
  const shiftOctave = (d) => { prefs.octave = Math.min(6, Math.max(1, prefs.octave + d)); buildKeys(); oct.textContent = prefs.octave; };
  const keysPanel = h('div', { class: 'stack' },
    h('div', { class: 'grid2' }, field('Timbre', select(Object.entries(INSTRUMENTS).map(([k, v]) => [k, v.name]), prefs.instrument, (v) => (prefs.instrument = v), 'Timbre')),
      h('div', { class: 'field' }, h('span', {}, 'Oitava'), h('div', { class: 'row' }, button('', () => shiftOctave(-1), { icon: 'left', title: 'Oitava abaixo' }), oct, button('', () => shiftOctave(1), { icon: 'right', title: 'Oitava acima' })))),
    toggle('Sustentar notas', prefs.sustain, (v) => { prefs.sustain = v; if (!v) releaseSustain(); }),
    keyboard);
  const drumPanel = h('div', { class: 'stack' }, kit);
  const showTab = () => { keysPanel.hidden = prefs.tab !== 'keys'; drumPanel.hidden = prefs.tab !== 'drums'; };
  root.append(h('div', { class: 'page instruments' }, h('h1', {}, 'Instrumentos'),
    segmented([['keys', 'Teclado'], ['drums', 'Bateria']], prefs.tab, (v) => { prefs.tab = v; showTab(); }, 'Instrumento'),
    recBar, toggle('Tocar junto com o projeto', prefs.along, (v) => (prefs.along = v), 'O playback começa no cursor quando a gravação inicia.'),
    keysPanel, drumPanel,
    slider({ label: 'Volume', min: -30, max: 6, step: 0.5, unit: 'dB', def: 0 }, prefs.volume, (v) => { prefs.volume = v; if (out) out.gain.value = Math.pow(10, v / 20); }),
    h('p', { class: 'hint' }, 'Os timbres são sintetizados no aparelho. Para sons amostrados, importe samples e use os pads do Beat Studio.')));
  buildKeys(); showTab(); paintRec();
  const resize = () => buildKeys();
  window.addEventListener('resize', resize);
  return {
    frame() { if (take && engine.ctx) clockOut.value = fmtTime(Math.max(0, clock())); },
    destroy() {
      window.removeEventListener('pointerup', upAll); window.removeEventListener('pointercancel', upAll); window.removeEventListener('keydown', kdown); window.removeEventListener('keyup', kup); window.removeEventListener('resize', resize);
      take = null; voices.forEach((e) => { e.dead = true; e.voice?.release(); }); releaseSustain();
      setTimeout(() => out?.disconnect(), 1500);
    },
  };
}
