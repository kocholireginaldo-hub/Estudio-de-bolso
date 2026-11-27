// Beat Studio: pads, sequenciador, padrões e envio ao multipista.
import { h, button, sheet, toast, fail, task, slider, select, field, segmented, confirmDialog, vibrate } from './ui.js';
import { store, commit, addMediaToProject } from './store.js';
import { media } from './storage.js';
import { engine } from './engine.js';
import { DRUMS, playBuffer } from './synth.js';
import { PATTERNS, ensureBeat, stepTime, quantizeHit, padBuffer, renderBeat } from './beat-core.js';
import { channelsOf } from './jobs.js';

export function mount(root, app) {
  const beat = () => (store.project.beat = ensureBeat(store.project.beat));
  const bpm = () => store.project.bpm;
  let selected = 0, playing = false, recording = false, timer = 0, startAt = 0, nextStep = 0, out = null, queue = [], openHat = null;
  const buffers = new Map();
  const edit = (label, fn, history = true) => commit(label, (p) => { p.beat = ensureBeat(p.beat); fn(p.beat); }, { history, kind: 'beat' });

  async function audio() {
    const ctx = await engine.ensure();
    if (!out || out.context !== ctx) { out = ctx.createGain(); out.connect(ctx.destination); }
    out.gain.value = Math.pow(10, beat().volume / 20);
    return ctx;
  }
  async function load(i) {
    const pad = beat().pads[i], key = `${pad.mediaId || pad.sound}`;
    if (!buffers.has(key)) buffers.set(key, await padBuffer(await audio(), pad));
    return buffers.get(key);
  }
  const bufferNow = (i) => buffers.get(`${beat().pads[i].mediaId || beat().pads[i].sound}`);
  function fire(i, at, velocity) {
    const pad = beat().pads[i], b = bufferNow(i);
    if (!b) return load(i).then(() => bufferNow(i) && fire(i, Math.max(at, engine.ctx.currentTime), velocity)).catch(fail);
    if (openHat && !pad.mediaId && pad.sound === 'hat') { openHat.stop(at); openHat = null; }
    const v = playBuffer(engine.ctx, out, b, at, { velocity, gainDb: pad.gain, pitch: pad.pitch });
    if (!pad.mediaId && pad.sound === 'openhat') openHat = v;
  }

  const patternSeconds = () => beat().steps * (15 / bpm());
  function schedule() {
    const b = beat(), ctx = engine.ctx;
    for (;;) {
      const cycle = Math.floor(nextStep / b.steps), step = nextStep % b.steps;
      const at = startAt + cycle * patternSeconds() + stepTime(step, bpm(), b.swing);
      if (at > ctx.currentTime + 0.14) break;
      queue.push({ step, at });
      for (const [i, data] of Object.entries(b.patterns[b.current])) {
        if (!data.v[step]) continue;
        // toques recém-gravados já soaram ao vivo
        if (data.skipUntil?.[step] > at) continue;
        fire(Number(i), Math.max(ctx.currentTime, at + (data.n?.[step] || 0) * (15 / bpm())), data.v[step]);
      }
      if (recording && step % 4 === 0) engine.tickSound(at, step === 0);
      nextStep++;
    }
  }
  let takeStarted = false; // a primeira batida de uma gravação cria o passo de desfazer
  async function start(rec = false) {
    await audio();
    engine.pause();
    await Promise.all(beat().pads.map((_, i) => load(i).catch(() => {})));
    stop();
    playing = true; recording = rec; nextStep = 0; queue = [];
    startAt = engine.ctx.currentTime + 0.1 + (rec ? (4 * 60) / bpm() : 0);
    if (rec) for (let i = 0; i < 4; i++) engine.tickSound(startAt - ((4 - i) * 60) / bpm(), i === 0);
    timer = setInterval(schedule, 30); schedule(); paintBar();
  }
  function stop() { clearInterval(timer); playing = false; recording = false; paintBar(); paintPlayhead(-1); }

  function hit(i, velocity) {
    vibrate();
    audio().then(() => {
      const ctx = engine.ctx;
      fire(i, ctx.currentTime, velocity);
      if (recording) {
        const heard = ctx.currentTime - (ctx.outputLatency || ctx.baseLatency || 0) - startAt;
        if (heard < -0.12) return;
        const b = beat(), len = patternSeconds();
        const q = quantizeHit(((heard % len) + len) % len, bpm(), b.steps, b.quantize);
        const target = startAt + Math.floor((heard + 0.12) / len) * len + stepTime(q.step, bpm(), b.swing);
        edit('Gravar toque', (x) => {
          const data = (x.patterns[x.current][i] ||= { v: [], n: [] });
          data.v[q.step] = velocity; (data.n ||= [])[q.step] = q.nudge;
          if (target > ctx.currentTime - 0.05) { (data.skipUntil ||= [])[q.step] = target + 0.1; }
        }, !takeStarted);
        takeStarted = true;
        paintSteps();
      }
    }).catch(fail);
  }

  /* ---------- Interface ---------- */
  const pads = h('div', { class: 'pads' }), steps = h('div', { class: 'steps' }), overview = h('div', { class: 'beat-overview' }), bar = h('div', { class: 'toolbar' });
  const padTitle = h('div', { class: 'row between' });

  function paintPads() {
    pads.replaceChildren(...beat().pads.map((pad, i) => {
      const el = h('button', { type: 'button', class: 'pad', 'aria-pressed': String(i === selected), style: `--h:${[48, 12, 188, 188, 330, 330, 96, 96, 205, 205, 140, 140, 8, 265, 28, 265][i]}` }, h('span', {}, pad.name));
      el.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        const r = el.getBoundingClientRect();
        selected = i; el.classList.add('hit'); setTimeout(() => el.classList.remove('hit'), 110);
        hit(i, Math.min(1, Math.max(0.35, 1.05 - ((e.clientY - r.top) / r.height) * 0.6)));
        for (const [k, c] of [...pads.children].entries()) c.setAttribute('aria-pressed', String(k === i));
        paintSteps();
      });
      el.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); selected = i; hit(i, 0.85); paintSteps(); } });
      return el;
    }));
  }

  function paintSteps() {
    const b = beat(), data = b.patterns[b.current][selected];
    padTitle.replaceChildren(h('b', {}, `${b.pads[selected].name} · padrão ${b.current}`), button('Configurar pad', padSheet, { icon: 'settings' }));
    steps.replaceChildren(...Array.from({ length: b.steps }, (_, s) => {
      const v = data?.v[s] || 0;
      return h('button', { type: 'button', class: `step${s % 4 === 0 ? ' beat' : ''}`, 'data-step': s, 'aria-pressed': String(!!v), 'aria-label': `Passo ${s + 1}`, style: v ? `--v:${v}` : '',
        onclick: () => {
          edit('Passo', (x) => {
            const d = (x.patterns[x.current][selected] ||= { v: [], n: [] });
            // toque alterna: normal → acento → fraco → vazio
            d.v[s] = !d.v[s] ? 0.8 : d.v[s] === 0.8 ? 1 : d.v[s] === 1 ? 0.5 : 0;
            if (d.n) d.n[s] = 0;
          });
          load(selected).catch(fail); paintSteps();
        } }, String(s + 1));
    }));
    const used = Object.entries(b.patterns[b.current]).filter(([, d]) => d.v.some(Boolean));
    overview.replaceChildren(...used.map(([i, d]) => h('button', { type: 'button', class: 'ov-row', onclick: () => { selected = Number(i); paintPads(); paintSteps(); } },
      h('span', {}, b.pads[i].name), h('span', { class: 'dots', style: `--n:${b.steps}` }, Array.from({ length: b.steps }, (_, s) => h('i', { class: d.v[s] ? 'on' : '' }))))));
  }
  function paintPlayhead(step) { for (const el of steps.children) el.classList.toggle('now', Number(el.dataset.step) === step); }

  function paintBar() {
    const b = beat();
    bar.replaceChildren(
      button(playing && !recording ? 'Parar' : 'Tocar padrão', () => (playing ? stop() : start(false).catch(fail)), { icon: playing ? 'stop' : 'play', kind: 'primary' }),
      button(recording ? 'Parar gravação' : 'Gravar toques', () => { takeStarted = false; if (recording) stop(); else start(true).catch(fail); }, { icon: 'record', kind: 'record', pressed: recording }),
      segmented(PATTERNS.map((p) => [p, p]), b.current, (v) => { edit('Padrão', (x) => (x.current = v), false); paintSteps(); }, 'Padrão'),
      button('Mais', () => {
        const s = sheet('Padrão');
        s.body.append(h('div', { class: 'menu' },
          ...PATTERNS.filter((p) => p !== beat().current).map((p) => button(`Copiar o padrão atual para ${p}`, () => { edit('Copiar padrão', (x) => (x.patterns[p] = structuredClone(x.patterns[x.current]))); s.close(); toast(`Copiado para ${p}.`); }, { icon: 'copy' })),
          button('Limpar este pad', () => { edit('Limpar pad', (x) => delete x.patterns[x.current][selected]); paintSteps(); s.close(); }, { icon: 'close' }),
          button('Limpar o padrão inteiro', async () => { if (await confirmDialog('Apagar todos os toques deste padrão?', { ok: 'Limpar', danger: true })) { edit('Limpar padrão', (x) => (x.patterns[x.current] = {})); paintSteps(); s.close(); } }, { icon: 'trash', kind: 'danger' })));
      }, { icon: 'more' }));
  }

  function padSheet() {
    const s = sheet(`Pad ${selected + 1}`), pad = beat().pads[selected], i = selected;
    const apply = (fn) => { edit('Configurar pad', (x) => fn(x.pads[i])); paintPads(); paintSteps(); load(i).then(() => fire(i, engine.ctx.currentTime, 0.85)).catch(fail); };
    const samples = h('select', { class: 'select', 'aria-label': 'Amostra da biblioteca' }, h('option', { value: '' }, 'Usar som sintetizado'));
    media.list().then((l) => { samples.append(...l.filter((m) => !m.incomplete && m.duration <= 30).map((m) => h('option', { value: m.id }, m.name))); samples.value = pad.mediaId || ''; samples.onchange = () => apply((p) => { p.mediaId = samples.value || null; p.name = samples.value ? samples.selectedOptions[0].textContent.slice(0, 24) : DRUMS[p.sound][0]; }); });
    s.body.append(
      field('Som sintetizado', select(Object.entries(DRUMS).map(([k, v]) => [k, v[0]]), pad.sound, (v) => { apply((p) => { p.sound = v; p.mediaId = null; p.name = DRUMS[v][0]; }); samples.value = ''; }, 'Som')),
      field('Amostra da biblioteca (até 30 s)', samples),
      field('Nome no pad', h('input', { class: 'text', value: pad.name, maxLength: 24, onchange: (e) => apply((p) => (p.name = e.target.value.trim() || p.name)) })),
      slider({ label: 'Volume', min: -24, max: 12, step: 0.5, unit: 'dB', def: 0 }, pad.gain, (v) => edit('Volume do pad', (x) => (x.pads[i].gain = v))),
      slider({ label: 'Afinação', min: -12, max: 12, step: 1, unit: 'st', def: 0 }, pad.pitch, (v) => edit('Afinação do pad', (x) => (x.pads[i].pitch = v))),
      button('Ouvir', () => load(i).then(() => fire(i, engine.ctx.currentTime, 0.85)).catch(fail), { icon: 'play' }));
  }

  const b0 = beat();
  const song = h('input', { class: 'text', value: b0.song, maxLength: 64, autocapitalize: 'characters', 'aria-label': 'Sequência de padrões', onchange: () => { const v = song.value.toUpperCase().replace(/[^ABCD]/g, '') || 'A'; song.value = v; edit('Sequência', (x) => (x.song = v)); } });
  async function send(toTrack) {
    stop();
    await task('Renderizando a batida…', async () => {
      const r = await renderBeat(beat(), bpm());
      const m = await media.createPcm({ name: `Batida ${beat().song} ×${beat().repeats} (${bpm()} BPM)`, channels: channelsOf(r.buffer), sampleRate: r.buffer.sampleRate, category: 'Samples', origin: 'beat' });
      if (toTrack) { await addMediaToProject(m.id, { type: 'bateria', start: engine.position }); toast('Batida enviada ao multipista.'); app.go('pistas'); }
      else toast('Batida salva na biblioteca.');
    });
  }

  root.append(h('div', { class: 'page beats' },
    h('h1', {}, 'Beat Studio'), bar, pads, padTitle, steps, overview,
    h('h2', {}, 'Ritmo'),
    slider({ label: 'BPM', min: 50, max: 220, step: 1, unit: '', def: 100 }, bpm(), (v) => commit('BPM', (p) => (p.bpm = v), { key: 'bpm', kind: 'beat' })),
    slider({ label: 'Swing', min: 0, max: 1, step: 0.01, unit: '%', def: 0 }, b0.swing, (v) => edit('Swing', (x) => (x.swing = v))),
    slider({ label: 'Volume', min: -30, max: 6, step: 0.5, unit: 'dB', def: -3 }, b0.volume, (v) => { edit('Volume da batida', (x) => (x.volume = v)); if (out) out.gain.value = Math.pow(10, v / 20); }),
    h('div', { class: 'grid2' },
      field('Passos', select([[16, '16 passos (1 compasso)'], [32, '32 passos (2 compassos)']], b0.steps, (v) => { stop(); edit('Passos', (x) => (x.steps = v)); paintSteps(); }, 'Passos')),
      field('Quantização ao gravar', select([[1, '1/16'], [2, '1/8'], [4, '1/4'], [0, 'Livre']], b0.quantize, (v) => edit('Quantização', (x) => (x.quantize = v), false), 'Quantização'))),
    h('h2', {}, 'Montar e enviar'),
    h('div', { class: 'grid2' }, field('Sequência de padrões', song, 'Ex.: AAAB'), field('Repetições', select([1, 2, 4, 8, 16, 32].map((n) => [n, `${n}×`]), b0.repeats, (v) => edit('Repetições', (x) => (x.repeats = v)), 'Repetições'))),
    h('div', { class: 'row wrap' }, button('Enviar ao multipista', () => send(true), { icon: 'tracks', kind: 'primary' }), button('Salvar na biblioteca', () => send(false), { icon: 'library' }))));
  paintBar(); paintPads(); paintSteps();
  beat().pads.forEach((_, i) => engine.ctx && load(i).catch(() => {}));

  return {
    frame() {
      if (!playing) return;
      const now = engine.ctx.currentTime - (engine.ctx.outputLatency || 0);
      while (queue.length && queue[0].at <= now) paintPlayhead(queue.shift().step);
    },
    change(d) { if (d.kind === 'history') { paintPads(); paintSteps(); paintBar(); } },
    destroy() { clearInterval(timer); playing = false; out?.disconnect(); },
  };
}
