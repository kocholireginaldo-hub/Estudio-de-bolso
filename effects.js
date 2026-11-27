// Registro de processadores. Cada um tem parâmetros reais, limites e um construtor Web Audio.
import { clamp, dbToGain } from './dsp.js';

const P = (k, label, min, max, def, unit = '', step = 0.1, extra = {}) => ({ k, label, min, max, def, unit, step, ...extra });
const F = (k, label, def, min = 20, max = 20000) => P(k, label, min, max, def, 'Hz', 1, { log: true });
const B = (k, label, def) => ({ k, label, type: 'bool', def });
const S = (k, label, options, def) => ({ k, label, type: 'select', options, def });
const MIX = (def) => P('mix', 'Mistura', 0, 1, def, '%', 0.01);

export const GEQ_FREQS = [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];

const gain = (ctx, v = 1) => { const g = ctx.createGain(); g.gain.value = v; return g; };
const biquad = (ctx, type, f, q = 0.707, g = 0) => { const n = ctx.createBiquadFilter(); n.type = type; n.frequency.value = f; n.Q.value = q; n.gain.value = g; return n; };
const smooth = (ctx, param, v) => {
  if (ctx instanceof AudioContext && ctx.state === 'running') param.setTargetAtTime(v, ctx.currentTime, 0.012);
  else { param.cancelScheduledValues(0); param.value = v; }
};
const unit = (input, output, set, dispose = () => {}, extra = {}) => ({ input, output, set, dispose: () => { dispose(); try { input.disconnect(); output.disconnect(); } catch { /* já desconectado */ } }, latency: 0, ...extra });

function wetDry(ctx) {
  const input = gain(ctx), output = gain(ctx), dry = gain(ctx), wet = gain(ctx);
  input.connect(dry); dry.connect(output); wet.connect(output);
  return { input, output, dry, wet, mix(m, keepDry = false) { smooth(ctx, wet.gain, m); smooth(ctx, dry.gain, keepDry ? 1 : 1 - m); } };
}

function worklet(name, latencySamples = () => 0) {
  return (ctx, p) => {
    const node = new AudioWorkletNode(ctx, name, { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2], channelCount: 2, channelCountMode: 'explicit', processorOptions: p });
    const u = unit(node, node, (np) => node.port.postMessage({ params: np }), () => { node.port.postMessage({ stop: true }); node.port.onmessage = null; });
    u.latency = latencySamples(ctx.sampleRate) / ctx.sampleRate;
    u.reduction = 0;
    node.port.onmessage = (e) => { if (e.data.reduction !== undefined) u.reduction = e.data.reduction; };
    return u;
  };
}

function lfo(ctx, rate, depth, target) {
  const o = ctx.createOscillator(), g = gain(ctx, depth);
  o.frequency.value = rate; o.connect(g); g.connect(target); o.start();
  return { o, g, stop: () => { try { o.stop(); } catch { /* nunca iniciou */ } o.disconnect(); g.disconnect(); } };
}

export function impulse(ctx, decay, damping, predelay) {
  const sr = ctx.sampleRate, pre = Math.round((predelay / 1000) * sr), n = Math.max(1, Math.round(decay * sr));
  const buf = ctx.createBuffer(2, pre + n, sr);
  for (let c = 0; c < 2; c++) {
    const d = buf.getChannelData(c);
    let seed = 1234 + c * 977, lp = 0;
    for (let i = 0; i < n; i++) {
      seed = (seed * 16807) % 2147483647;
      const noise = seed / 1073741823.5 - 1, t = i / n;
      const k = clamp(1 - damping * (0.25 + 0.72 * t), 0.03, 1);
      lp += k * (noise - lp);
      d[pre + i] = lp * Math.pow(10, -3 * t) * Math.min(1, i / (sr * 0.004));
    }
  }
  return buf;
}

function shaper(ctx, curveFn) {
  const w = ctx.createWaveShaper(); w.oversample = '4x';
  w.setDrive = (d) => { const c = new Float32Array(2049); for (let i = 0; i < c.length; i++) c[i] = curveFn(i / 1024 - 1, d); w.curve = c; };
  return w;
}

const HP_Q = { 12: [-3.01], 24: [-5.33, 2.32] }; // Q de passa-alta/baixa é em dB na Web Audio

export const EFFECTS = {
  filter: {
    name: 'Filtro', group: 'Filtros', params: [S('type', 'Tipo', [['highpass', 'Passa-alta'], ['lowpass', 'Passa-baixa'], ['bandpass', 'Passa-banda'], ['notch', 'Rejeita-banda']], 'highpass'), F('freq', 'Frequência', 80), P('q', 'Ressonância (Q)', 0.1, 18, 0.7), S('slope', 'Inclinação', [[12, '12 dB/oit'], [24, '24 dB/oit']], 12)],
    create(ctx, p) {
      const input = gain(ctx), output = gain(ctx), a = biquad(ctx, 'highpass', 80), b = biquad(ctx, 'highpass', 80);
      let two = null;
      const set = (n) => {
        const dbq = n.type === 'highpass' || n.type === 'lowpass';
        [a, b].forEach((f, i) => { f.type = n.type; smooth(ctx, f.frequency, n.freq); smooth(ctx, f.Q, dbq ? 20 * Math.log10(n.q) + (i ? 3 : 0) : n.q); });
        const want = Number(n.slope) === 24;
        if (want !== two) { two = want; input.disconnect(); a.disconnect(); b.disconnect(); input.connect(a); if (two) { a.connect(b); b.connect(output); } else a.connect(output); }
      };
      set(p);
      return unit(input, output, set, () => { a.disconnect(); b.disconnect(); });
    },
  },
  eq10: {
    name: 'EQ gráfico 10 bandas', group: 'Equalização', params: GEQ_FREQS.map((f, i) => P('b' + i, f >= 1000 ? f / 1000 + ' kHz' : f + ' Hz', -12, 12, 0, 'dB', 0.5)),
    create(ctx, p) {
      const bands = GEQ_FREQS.map((f) => biquad(ctx, 'peaking', f, 1.414));
      bands.reduce((a, b) => (a.connect(b), b));
      const set = (n) => bands.forEach((b, i) => smooth(ctx, b.gain, n['b' + i]));
      set(p);
      return unit(bands[0], bands[9], set, () => bands.forEach((b) => b.disconnect()), { filters: bands });
    },
  },
  peq: {
    name: 'EQ paramétrico', group: 'Equalização',
    params: [
      B('hpOn', 'Passa-alta ligado', false), F('hpFreq', 'Passa-alta', 80, 20, 1000), S('hpSlope', 'Inclinação PA', [[12, '12 dB'], [24, '24 dB']], 12),
      F('lsFreq', 'Shelf grave', 120, 30, 600), P('lsGain', 'Ganho grave', -15, 15, 0, 'dB', 0.5),
      F('p1Freq', 'Banda 1', 300), P('p1Gain', 'Ganho 1', -18, 18, 0, 'dB', 0.5), P('p1Q', 'Q 1', 0.2, 12, 1),
      F('p2Freq', 'Banda 2', 1200), P('p2Gain', 'Ganho 2', -18, 18, 0, 'dB', 0.5), P('p2Q', 'Q 2', 0.2, 12, 1),
      F('p3Freq', 'Banda 3', 4000), P('p3Gain', 'Ganho 3', -18, 18, 0, 'dB', 0.5), P('p3Q', 'Q 3', 0.2, 12, 1),
      F('hsFreq', 'Shelf agudo', 8000, 1500, 18000), P('hsGain', 'Ganho agudo', -15, 15, 0, 'dB', 0.5),
      B('lpOn', 'Passa-baixa ligado', false), F('lpFreq', 'Passa-baixa', 16000, 1000, 20000),
    ],
    create(ctx, p) {
      const input = gain(ctx), output = gain(ctx);
      const hp = biquad(ctx, 'highpass', 80, -3.01), hp2 = biquad(ctx, 'highpass', 80, 2.32), ls = biquad(ctx, 'lowshelf', 120);
      const pk = [1, 2, 3].map(() => biquad(ctx, 'peaking', 1000, 1));
      const hs = biquad(ctx, 'highshelf', 8000), lp = biquad(ctx, 'lowpass', 16000, -3.01);
      const all = [hp, hp2, ls, ...pk, hs, lp];
      let key = '';
      const unitObj = unit(input, output, null, () => all.forEach((n) => n.disconnect()), { filters: [] });
      unitObj.set = (n) => {
        const steep = Number(n.hpSlope) === 24;
        smooth(ctx, hp.frequency, n.hpFreq); smooth(ctx, hp2.frequency, n.hpFreq);
        smooth(ctx, hp.Q, steep ? -5.33 : -3.01);
        smooth(ctx, ls.frequency, n.lsFreq); smooth(ctx, ls.gain, n.lsGain);
        pk.forEach((f, i) => { smooth(ctx, f.frequency, n[`p${i + 1}Freq`]); smooth(ctx, f.gain, n[`p${i + 1}Gain`]); smooth(ctx, f.Q, n[`p${i + 1}Q`]); });
        smooth(ctx, hs.frequency, n.hsFreq); smooth(ctx, hs.gain, n.hsGain); smooth(ctx, lp.frequency, n.lpFreq);
        const k = `${n.hpOn}${steep}${n.lpOn}`;
        if (k !== key) {
          key = k; input.disconnect(); all.forEach((x) => x.disconnect());
          const chain = [...(n.hpOn ? (steep ? [hp, hp2] : [hp]) : []), ls, ...pk, hs, ...(n.lpOn ? [lp] : [])];
          let last = input; for (const x of chain) { last.connect(x); last = x; } last.connect(output);
          unitObj.filters = chain;
        }
      };
      unitObj.set(p);
      return unitObj;
    },
  },
  compressor: {
    name: 'Compressor', group: 'Dinâmica',
    params: [P('threshold', 'Limiar', -60, 0, -18, 'dB', 0.5), P('ratio', 'Razão', 1, 20, 3, ':1', 0.1), P('attack', 'Ataque', 0.1, 200, 10, 'ms', 0.1), P('release', 'Relaxamento', 10, 1000, 120, 'ms', 1), P('knee', 'Joelho', 0, 24, 6, 'dB', 0.5), P('makeup', 'Compensação', 0, 24, 0, 'dB', 0.5)],
    create: worklet('studio-compressor'),
  },
  limiter: {
    name: 'Limiter', group: 'Dinâmica', params: [P('gain', 'Ganho de entrada', -12, 24, 0, 'dB', 0.1), P('ceiling', 'Teto', -12, 0, -1, 'dBFS', 0.1), P('release', 'Relaxamento', 10, 500, 80, 'ms', 1)],
    create: worklet('studio-limiter', (sr) => Math.round(sr * 0.005) - 1),
  },
  gate: {
    name: 'Noise gate', group: 'Dinâmica', params: [P('threshold', 'Limiar', -80, 0, -45, 'dB', 0.5), P('attack', 'Ataque', 0.1, 50, 2, 'ms'), P('hold', 'Retenção', 0, 500, 80, 'ms', 1), P('release', 'Relaxamento', 10, 1000, 150, 'ms', 1), P('range', 'Atenuação', -80, 0, -40, 'dB', 1)],
    create: worklet('studio-gate'),
  },
  deesser: {
    name: 'De-esser', group: 'Dinâmica', params: [F('freq', 'Frequência', 6000, 2500, 11000), P('threshold', 'Limiar', -60, 0, -30, 'dB', 0.5), P('range', 'Redução máxima', 0, 18, 8, 'dB', 0.5)],
    create: worklet('studio-deesser'),
  },
  denoise: {
    name: 'Redução de ruído', group: 'Restauração', params: [P('amount', 'Redução', 0, 30, 12, 'dB', 1), P('sensitivity', 'Sensibilidade', 0.5, 3, 1.4, '×', 0.1)],
    create: worklet('studio-denoise', () => 1024),
  },
  saturation: {
    name: 'Saturação', group: 'Cor', params: [P('drive', 'Intensidade', 0, 1, 0.3, '%', 0.01), MIX(1)],
    create(ctx, p) {
      const m = wetDry(ctx), w = shaper(ctx, (x, d) => Math.tanh((1 + d * 5) * x) / (1 + d * 1.6) / Math.tanh(1 + d * 0.4));
      m.input.connect(w); w.connect(m.wet);
      let last = -1;
      const set = (n) => { if (n.drive !== last) w.setDrive((last = n.drive)); m.mix(n.mix); };
      set(p);
      return unit(m.input, m.output, set, () => w.disconnect());
    },
  },
  distortion: {
    name: 'Distorção', group: 'Cor', params: [P('drive', 'Ganho', 0, 1, 0.45, '%', 0.01), F('tone', 'Tom', 4500, 800, 12000), P('level', 'Saída', -24, 6, -8, 'dB', 0.5), MIX(1)],
    create(ctx, p) {
      const m = wetDry(ctx), w = shaper(ctx, (x, d) => { const k = 1 + d * 40, v = x * k; return v >= 0 ? v / (1 + v) * (1 + 1 / k) : Math.max(-1, Math.tanh(v) * (1 + 0.5 / k)); });
      const dc = biquad(ctx, 'highpass', 25, -3), lp = biquad(ctx, 'lowpass', 4500, -3), lv = gain(ctx);
      m.input.connect(w); w.connect(dc); dc.connect(lp); lp.connect(lv); lv.connect(m.wet);
      let last = -1;
      const set = (n) => { if (n.drive !== last) w.setDrive((last = n.drive)); smooth(ctx, lp.frequency, n.tone); smooth(ctx, lv.gain, dbToGain(n.level)); m.mix(n.mix); };
      set(p);
      return unit(m.input, m.output, set, () => [w, dc, lp, lv].forEach((x) => x.disconnect()));
    },
  },
  reverb: {
    name: 'Reverb', group: 'Ambiência', params: [P('decay', 'Duração', 0.2, 8, 1.8, 's', 0.1), P('predelay', 'Pré-atraso', 0, 150, 18, 'ms', 1), P('damping', 'Abafamento', 0, 1, 0.5, '%', 0.01), MIX(0.22)],
    create(ctx, p) {
      const m = wetDry(ctx), c = ctx.createConvolver();
      m.input.connect(c); c.connect(m.wet);
      let key = '';
      const set = (n) => { const k = `${n.decay}|${n.damping}|${n.predelay}`; if (k !== key) { key = k; c.buffer = impulse(ctx, n.decay, n.damping, n.predelay); } m.mix(n.mix); };
      set(p);
      return unit(m.input, m.output, set, () => c.disconnect());
    },
  },
  delay: {
    name: 'Delay', group: 'Ambiência', params: [P('time', 'Tempo', 20, 1500, 330, 'ms', 1), P('feedback', 'Repetições', 0, 0.92, 0.35, '%', 0.01), F('tone', 'Tom', 5000, 500, 16000), MIX(0.25)],
    create(ctx, p) {
      const m = wetDry(ctx), d = ctx.createDelay(2), fb = gain(ctx), lp = biquad(ctx, 'lowpass', 5000, -3);
      m.input.connect(d); d.connect(lp); lp.connect(fb); fb.connect(d); lp.connect(m.wet);
      const set = (n) => { smooth(ctx, d.delayTime, n.time / 1000); smooth(ctx, fb.gain, n.feedback); smooth(ctx, lp.frequency, n.tone); m.mix(n.mix, !n.wetOnly); };
      set(p);
      return unit(m.input, m.output, set, () => [d, fb, lp].forEach((x) => x.disconnect()));
    },
  },
  echo: {
    name: 'Eco estéreo', group: 'Ambiência', params: [P('time', 'Tempo', 60, 1000, 280, 'ms', 1), P('feedback', 'Repetições', 0, 0.9, 0.4, '%', 0.01), MIX(0.3)],
    create(ctx, p) {
      const m = wetDry(ctx), l = ctx.createDelay(2), r = ctx.createDelay(2), lf = gain(ctx), rf = gain(ctx), merge = ctx.createChannelMerger(2), mono = gain(ctx);
      mono.channelCount = 1; mono.channelCountMode = 'explicit';
      m.input.connect(mono); mono.connect(l); l.connect(lf); lf.connect(r); r.connect(rf); rf.connect(l);
      l.connect(merge, 0, 0); r.connect(merge, 0, 1); merge.connect(m.wet);
      const set = (n) => { smooth(ctx, l.delayTime, n.time / 1000); smooth(ctx, r.delayTime, n.time / 1000); smooth(ctx, lf.gain, n.feedback); smooth(ctx, rf.gain, n.feedback); m.mix(n.mix, true); };
      set(p);
      return unit(m.input, m.output, set, () => [l, r, lf, rf, merge, mono].forEach((x) => x.disconnect()));
    },
  },
  chorus: {
    name: 'Chorus', group: 'Modulação', params: [P('rate', 'Velocidade', 0.05, 8, 0.9, 'Hz', 0.05), P('depth', 'Profundidade', 0, 1, 0.5, '%', 0.01), MIX(0.45)],
    create(ctx, p) {
      const m = wetDry(ctx), parts = [0.017, 0.025].map((base, i) => {
        const d = ctx.createDelay(0.1), pan = ctx.createStereoPanner(); d.delayTime.value = base; pan.pan.value = i ? 0.6 : -0.6;
        m.input.connect(d); d.connect(pan); pan.connect(m.wet);
        return { d, pan, mod: lfo(ctx, 1, 0.002, d.delayTime) };
      });
      const set = (n) => { parts.forEach((q, i) => { smooth(ctx, q.mod.o.frequency, n.rate * (i ? 1.27 : 1)); smooth(ctx, q.mod.g.gain, n.depth * 0.006); }); m.mix(n.mix); };
      set(p);
      return unit(m.input, m.output, set, () => parts.forEach((q) => { q.mod.stop(); q.d.disconnect(); q.pan.disconnect(); }));
    },
  },
  flanger: {
    name: 'Flanger', group: 'Modulação', params: [P('rate', 'Velocidade', 0.02, 5, 0.25, 'Hz', 0.01), P('depth', 'Profundidade', 0, 1, 0.7, '%', 0.01), P('feedback', 'Realimentação', 0, 0.9, 0.5, '%', 0.01), MIX(0.5)],
    create(ctx, p) {
      const m = wetDry(ctx), d = ctx.createDelay(0.05), fb = gain(ctx); d.delayTime.value = 0.006;
      const mod = lfo(ctx, 0.25, 0.003, d.delayTime);
      m.input.connect(d); d.connect(fb); fb.connect(d); d.connect(m.wet);
      const set = (n) => { smooth(ctx, mod.o.frequency, n.rate); smooth(ctx, mod.g.gain, n.depth * 0.0045); smooth(ctx, fb.gain, n.feedback); m.mix(n.mix); };
      set(p);
      return unit(m.input, m.output, set, () => { mod.stop(); d.disconnect(); fb.disconnect(); });
    },
  },
  phaser: {
    name: 'Phaser', group: 'Modulação', params: [P('rate', 'Velocidade', 0.02, 6, 0.5, 'Hz', 0.01), P('depth', 'Profundidade', 0, 1, 0.7, '%', 0.01), MIX(0.5)],
    create(ctx, p) {
      const m = wetDry(ctx), stages = [350, 500, 700, 950, 1300, 1800].map((f) => biquad(ctx, 'allpass', f, 0.6));
      const mod = lfo(ctx, 0.5, 400, stages[0].frequency);
      stages.forEach((s) => mod.g.connect(s.frequency)); mod.g.disconnect(stages[0].frequency); mod.g.connect(stages[0].frequency);
      let last = m.input; for (const s of stages) { last.connect(s); last = s; } last.connect(m.wet);
      const set = (n) => { smooth(ctx, mod.o.frequency, n.rate); smooth(ctx, mod.g.gain, n.depth * 320); m.mix(n.mix); };
      set(p);
      return unit(m.input, m.output, set, () => { mod.stop(); stages.forEach((s) => s.disconnect()); });
    },
  },
  ringmod: {
    name: 'Modulação em anel', group: 'Voz criativa', params: [F('freq', 'Portadora', 55, 5, 2000), MIX(0.8)],
    create(ctx, p) {
      const m = wetDry(ctx), vca = gain(ctx, 0), mod = lfo(ctx, 55, 1, vca.gain);
      m.input.connect(vca); vca.connect(m.wet);
      const set = (n) => { smooth(ctx, mod.o.frequency, n.freq); m.mix(n.mix); };
      set(p);
      return unit(m.input, m.output, set, () => { mod.stop(); vca.disconnect(); });
    },
  },
  pitch: {
    name: 'Altura (tempo real)', group: 'Voz criativa', params: [P('semitones', 'Semitons', -12, 12, 0, 'st', 0.5), MIX(1)],
    create: worklet('studio-pitch'),
  },
};

export function defaults(type) { return Object.fromEntries(EFFECTS[type].params.map((p) => [p.k, p.def])); }

/** Garante que qualquer conjunto de parâmetros (importado ou vindo da IA) seja válido. */
export function sanitize(type, params = {}) {
  const out = {};
  for (const s of EFFECTS[type].params) {
    const v = params[s.k];
    if (s.type === 'bool') out[s.k] = typeof v === 'boolean' ? v : s.def;
    else if (s.type === 'select') { const hit = s.options.find((o) => String(o[0]) === String(v)); out[s.k] = hit ? hit[0] : s.def; }
    else out[s.k] = typeof v === 'number' && Number.isFinite(v) ? clamp(v, s.min, s.max) : s.def;
  }
  return out;
}

export function newEffect(type, params = {}) {
  return { id: 'fx' + Math.random().toString(36).slice(2, 9), type, enabled: true, params: sanitize(type, { ...defaults(type), ...params }) };
}

/** Monta uma cadeia em série. `update` aplica parâmetros sem reconstruir os nós. */
export function buildChain(ctx, list) {
  const input = gain(ctx), output = gain(ctx);
  const items = list.filter((e) => e.enabled && EFFECTS[e.type]).map((e) => ({ id: e.id, type: e.type, unit: EFFECTS[e.type].create(ctx, sanitize(e.type, e.params)), json: JSON.stringify(e.params) }));
  let last = input;
  for (const it of items) { last.connect(it.unit.input); last = it.unit.output; }
  last.connect(output);
  return {
    input, output, items, signature: chainSignature(list),
    latency: items.reduce((s, i) => s + i.unit.latency, 0),
    update(next) {
      for (const it of items) {
        const e = next.find((x) => x.id === it.id);
        if (!e) continue;
        const json = JSON.stringify(e.params);
        if (json !== it.json) { it.json = json; it.unit.set(sanitize(it.type, e.params)); }
      }
    },
    dispose() { for (const it of items) it.unit.dispose(); input.disconnect(); output.disconnect(); },
  };
}
export const chainSignature = (list) => list.filter((e) => e.enabled).map((e) => e.id + e.type).join(',');

/** Curva de resposta (dB) calculada pelos próprios filtros usados no áudio. */
let probeCtx = null;
export function eqResponse(effects, freqs) {
  probeCtx ||= new OfflineAudioContext(1, 1, 48000);
  const total = new Float32Array(freqs.length), mag = new Float32Array(freqs.length), ph = new Float32Array(freqs.length);
  for (const e of effects) {
    if (!e.enabled || !['eq10', 'peq', 'filter'].includes(e.type)) continue;
    const u = EFFECTS[e.type].create(probeCtx, sanitize(e.type, e.params));
    let filters = u.filters;
    if (e.type === 'filter') {
      const p = sanitize('filter', e.params), dbq = p.type === 'highpass' || p.type === 'lowpass';
      filters = (Number(p.slope) === 24 ? [0, 3] : [0]).map((add) => biquad(probeCtx, p.type, p.freq, dbq ? 20 * Math.log10(p.q) + add : p.q));
    }
    for (const f of filters) { f.getFrequencyResponse(freqs, mag, ph); for (let i = 0; i < total.length; i++) total[i] += 20 * Math.log10(mag[i] + 1e-9); }
    u.dispose();
  }
  return total;
}
