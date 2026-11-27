// Motor de áudio central: grafo de mixagem, transporte no relógio de áudio, medição e renderização offline.
// A mesma montagem de grafo é usada ao tocar e ao exportar.
import { buildChain, chainSignature, EFFECTS, sanitize } from './effects.js';
import { media } from './storage.js';
import { dbToGain, gainToDb, clamp } from './dsp.js';
import { store, emit, projectDuration } from './store.js';

const LOOKAHEAD = 1.2, TICK = 120;

export async function loadWorklets(ctx) {
  if (!ctx.audioWorklet) throw new Error('Este navegador não oferece AudioWorklet. Use o Chrome atualizado e abra o app por HTTPS.');
  await ctx.audioWorklet.addModule(new URL('./dsp-worklet.js', import.meta.url));
}

const audible = (p, t) => !t.mute && (!p.tracks.some((x) => x.solo) || t.solo);

/* ---------- Grafo de mixagem ---------- */
export class Mix {
  constructor(ctx, { meters = true } = {}) {
    this.ctx = ctx; this.meters = meters; this.channels = new Map();
    const g = (v = 1) => { const n = ctx.createGain(); n.gain.value = v; return n; };
    this.gain = g;
    this.masterIn = g(); this.masterFader = g(); this.output = g();
    this.master = { chain: null };
    this.masterFader.connect(this.output);
    this.buses = {};
    for (const [name, type] of [['reverb', 'reverb'], ['delay', 'delay']]) {
      const input = g(), level = g();
      const fx = EFFECTS[type].create(ctx, { ...sanitize(type, {}), wetOnly: true });
      input.connect(fx.input); fx.output.connect(level); level.connect(this.masterIn);
      this.buses[name] = { input, level, fx, type, json: '' };
    }
    if (meters) {
      const split = ctx.createChannelSplitter(2);
      this.output.channelCount = 2; this.output.channelCountMode = 'explicit';
      this.output.connect(split);
      this.masterAnalysers = [0, 1].map((i) => { const a = ctx.createAnalyser(); a.fftSize = 2048; split.connect(a, i); return a; });
      this.spectrum = ctx.createAnalyser(); this.spectrum.fftSize = 4096; this.spectrum.smoothingTimeConstant = 0.75; this.output.connect(this.spectrum);
    }
  }

  channel(id) {
    let c = this.channels.get(id);
    if (c) return c;
    const ctx = this.ctx, g = this.gain;
    c = { id, input: g(), auto: g(), fader: g(), mute: g(), pan: ctx.createStereoPanner(), comp: ctx.createDelay(1), sends: { reverb: g(0), delay: g(0) }, chain: null };
    // entrada estéreo explícita: fontes mono entram centradas e o pan age de forma consistente
    c.input.channelCount = 2; c.input.channelCountMode = 'explicit';
    c.auto.connect(c.fader); c.fader.connect(c.mute); c.mute.connect(c.pan); c.pan.connect(c.comp); c.comp.connect(this.masterIn);
    for (const k of ['reverb', 'delay']) { c.comp.connect(c.sends[k]); c.sends[k].connect(this.buses[k].input); }
    if (this.meters) { c.analyser = ctx.createAnalyser(); c.analyser.fftSize = 1024; c.pan.connect(c.analyser); c.spectrum = ctx.createAnalyser(); c.spectrum.fftSize = 4096; c.spectrum.smoothingTimeConstant = 0.75; c.auto.connect(c.spectrum); }
    this.channels.set(id, c);
    return c;
  }

  setChain(holder, from, to, effects) {
    if (!holder.chain || holder.chain.signature !== chainSignature(effects)) {
      from.disconnect();
      holder.chain?.dispose();
      holder.chain = buildChain(this.ctx, effects);
      from.connect(holder.chain.input); holder.chain.output.connect(to);
      if (holder.spectrumTap) from.connect(holder.spectrumTap);
    } else holder.chain.update(effects);
  }

  set(param, v) {
    if (this.ctx instanceof AudioContext && this.ctx.state === 'running') param.setTargetAtTime(v, this.ctx.currentTime, 0.012);
    else { param.cancelScheduledValues(0); param.value = v; }
  }

  sync(p, { solo = null } = {}) {
    for (const [id, c] of this.channels) if (!p.tracks.some((t) => t.id === id)) { this.disposeChannel(c); this.channels.delete(id); }
    for (const t of p.tracks) {
      const c = this.channel(t.id);
      if (!c.trim) { c.trim = this.gain(); c.input.connect(c.trim); }
      this.set(c.trim.gain, dbToGain(t.gain));
      this.setChain(c, c.trim, c.auto, t.effects);
      this.set(c.fader.gain, t.volume <= -60 ? 0 : dbToGain(t.volume));
      const on = solo ? solo.has(t.id) : audible(p, t);
      this.set(c.mute.gain, on ? 1 : 0);
      this.set(c.pan.pan, t.pan);
      for (const k of ['reverb', 'delay']) this.set(c.sends[k].gain, t.sends[k] <= -60 ? 0 : dbToGain(t.sends[k]));
    }
    this.setChain(this.master, this.masterIn, this.masterFader, p.master.effects);
    this.set(this.masterFader.gain, p.master.volume <= -60 ? 0 : dbToGain(p.master.volume));
    for (const [k, b] of Object.entries(this.buses)) {
      const params = sanitize(b.type, { ...p.buses[k].params, mix: 1 }), json = JSON.stringify(params);
      if (json !== b.json) { b.json = json; b.fx.set({ ...params, wetOnly: true }); }
      this.set(b.level.gain, dbToGain(p.buses[k].level));
    }
    this.compensate();
  }

  /** Compensação de latência entre faixas (limiter e redução de ruído atrasam o sinal). */
  compensate() {
    const max = Math.max(0, ...[...this.channels.values()].map((c) => c.chain?.latency || 0));
    for (const c of this.channels.values()) {
      const d = max - (c.chain?.latency || 0);
      if (c.comp.delayTime.value !== d) c.comp.delayTime.value = d;
    }
    this.latency = max + (this.master.chain?.latency || 0);
  }

  disposeChannel(c) {
    c.chain?.dispose();
    for (const n of [c.input, c.trim, c.auto, c.fader, c.mute, c.pan, c.comp, c.sends.reverb, c.sends.delay, c.analyser, c.spectrum]) n?.disconnect();
  }
  dispose() {
    for (const c of this.channels.values()) this.disposeChannel(c);
    this.channels.clear(); this.master.chain?.dispose();
    for (const b of Object.values(this.buses)) { b.fx.dispose(); b.input.disconnect(); b.level.disconnect(); }
    this.output.disconnect(); this.masterFader.disconnect(); this.masterIn.disconnect();
  }

  /** Agenda as regiões do intervalo [from, to) do projeto começando no instante `when`. */
  schedule(p, buffers, from, to, when, sink) {
    for (const t of p.tracks) {
      const c = this.channel(t.id);
      // automação de volume (ex.: ducking)
      if (t.automation.length) {
        const pts = t.automation, at = (x) => {
          let prev = pts[0];
          if (x <= prev.t) return prev.db;
          for (const q of pts) { if (q.t >= x) return prev.db + ((q.db - prev.db) * (x - prev.t)) / Math.max(1e-6, q.t - prev.t); prev = q; }
          return prev.db;
        };
        c.auto.gain.setValueAtTime(dbToGain(at(from)), when);
        for (const q of pts) if (q.t > from && q.t < to) c.auto.gain.linearRampToValueAtTime(dbToGain(q.db), when + q.t - from);
        if (Number.isFinite(to)) c.auto.gain.linearRampToValueAtTime(dbToGain(at(to)), when + to - from);
      }
      for (const r of t.regions) {
        const buf = buffers.get(r.mediaId);
        const a = Math.max(from, r.start), b = Math.min(to, r.start + r.duration);
        if (!buf || b - a <= 0.0005) continue;
        const src = this.ctx.createBufferSource(); src.buffer = buf;
        const g = this.ctx.createGain();
        const peak = dbToGain(r.gain), fi = Math.min(r.fadeIn, r.duration), fo = Math.min(r.fadeOut, r.duration - fi);
        const into = a - r.start, t0 = when + (a - from), end = when + (b - from);
        const env = (x) => peak * Math.min(1, fi > 0 ? x / fi : 1, fo > 0 ? (r.duration - x) / fo : 1);
        g.gain.setValueAtTime(clamp(env(into), 0, peak), t0);
        const knots = [fi, r.duration - fo, r.duration].filter((x) => x > into && x < b - r.start);
        knots.push(b - r.start);
        for (const x of knots) g.gain.linearRampToValueAtTime(clamp(env(x), 0, peak), t0 + (x - into));
        src.connect(g); g.connect(c.input);
        src.start(t0, r.offset + into, b - a);
        src.stop(end + 0.01);
        const item = { src, g, trackId: t.id };
        sink?.add(item);
        src.onended = () => { src.disconnect(); g.disconnect(); sink?.delete(item); };
      }
    }
  }
}

export async function loadBuffers(p, onProgress) {
  const ids = [...new Set(p.tracks.flatMap((t) => t.regions.map((r) => r.mediaId)))];
  const map = new Map(), missing = [];
  for (let i = 0; i < ids.length; i++) {
    try { map.set(ids[i], await media.buffer(ids[i])); } catch (e) { missing.push(e.message); }
    onProgress?.((i + 1) / ids.length);
  }
  map.missing = missing;
  return map;
}

/** Renderiza o projeto (ou parte dele) com o mesmo motor usado na reprodução. */
export async function render(project, { sampleRate = 48000, start = 0, end = null, tracks = null, tail = null, master = true, channelsOnly = false } = {}) {
  const p = structuredClone(project);
  if (!master) { p.master = { volume: 0, effects: [] }; }
  if (channelsOnly) { for (const t of p.tracks) { t.volume = 0; t.pan = 0; t.sends = { reverb: -60, delay: -60 }; t.automation = []; } }
  const dur = (end ?? projectDuration(p)) - start;
  if (dur <= 0) throw new Error('Não há áudio no intervalo escolhido.');
  const ambient = p.tracks.some((t) => t.sends.reverb > -60 || t.sends.delay > -60) || [...p.tracks.flatMap((t) => t.effects), ...p.master.effects].some((e) => e.enabled && ['reverb', 'delay', 'echo'].includes(e.type));
  const extra = tail ?? (end === null && ambient ? 3 : 0);
  const probe = new OfflineAudioContext(2, 128, sampleRate);
  await loadWorklets(probe);
  // a latência precisa ser conhecida antes de definir o tamanho do buffer
  const probeMix = new Mix(probe, { meters: false }); probeMix.sync(p);
  const latency = probeMix.latency; probeMix.dispose();
  const frames = Math.ceil((dur + extra) * sampleRate), lead = Math.round(latency * sampleRate);
  if ((frames + lead) * 8 > 900 * 1024 * 1024) throw new Error('A mixagem é longa demais para a memória deste aparelho. Exporte em partes.');
  const ctx = new OfflineAudioContext(2, frames + lead, sampleRate);
  await loadWorklets(ctx);
  const mix = new Mix(ctx, { meters: false });
  mix.sync(p, { solo: tracks ? new Set(tracks) : null });
  const buffers = await loadBuffers(p);
  if (buffers.missing.length) throw new Error(buffers.missing[0]);
  mix.output.connect(ctx.destination);
  mix.schedule(p, buffers, start, start + dur, 0);
  const out = await ctx.startRendering();
  mix.dispose();
  const trimmed = new AudioBuffer({ numberOfChannels: 2, length: frames, sampleRate });
  for (let c = 0; c < 2; c++) trimmed.copyToChannel(out.getChannelData(c).subarray(lead, lead + frames), c);
  return trimmed;
}

/** Processa um AudioBuffer por uma cadeia de efeitos (usado em "aplicar ao trecho"). */
export async function processBuffer(buffer, effects, { tail = 0 } = {}) {
  const sr = buffer.sampleRate;
  const probe = new OfflineAudioContext(2, 128, sr); await loadWorklets(probe);
  const pc = buildChain(probe, effects); const lead = Math.round(pc.latency * sr); pc.dispose();
  const frames = buffer.length + Math.round(tail * sr);
  const ctx = new OfflineAudioContext(2, frames + lead, sr); await loadWorklets(ctx);
  const chain = buildChain(ctx, effects), src = ctx.createBufferSource(), stereo = ctx.createGain();
  stereo.channelCount = 2; stereo.channelCountMode = 'explicit';
  src.buffer = buffer; src.connect(stereo); stereo.connect(chain.input); chain.output.connect(ctx.destination); src.start();
  const out = await ctx.startRendering(); chain.dispose();
  return [0, 1].map((c) => out.getChannelData(c).slice(lead, lead + frames));
}

/* ---------- Transporte ---------- */
class Engine {
  constructor() {
    this.ctx = null; this.mix = null; this.state = 'stopped'; this.position = 0; this.sources = new Set(); this.buffers = new Map();
    this.segments = []; this.timer = 0; this.settings = { sampleRate: 0, latencyHint: 'interactive', outputId: '' }; this.token = 0;
  }

  async ensure() {
    if (!this.ctx || this.ctx.state === 'closed') {
      const opts = { latencyHint: this.settings.latencyHint };
      if (this.settings.sampleRate) opts.sampleRate = this.settings.sampleRate;
      const ctx = new AudioContext(opts);
      this.ready = (async () => {
        await loadWorklets(ctx);
        this.mix = new Mix(ctx);
        this.monitorBus = ctx.createGain();
        this.playbackLevel = ctx.createGain();
        this.mix.output.connect(this.playbackLevel); this.playbackLevel.connect(ctx.destination); this.monitorBus.connect(ctx.destination);
        this.click = ctx.createGain(); this.click.gain.value = 0.35; this.click.connect(ctx.destination);
        if (this.settings.outputId && ctx.setSinkId) await ctx.setSinkId(this.settings.outputId).catch(() => emit('warn', 'A saída de áudio escolhida não está disponível.'));
        if (store.project) this.mix.sync(store.project);
      })();
      this.ctx = ctx;
      ctx.onstatechange = () => emit('transport', this.state);
    }
    await this.ready;
    if (this.ctx.state !== 'running') await Promise.race([this.ctx.resume(), new Promise((r) => setTimeout(r, 800))]);
    return this.ctx;
  }

  async reset() {
    this.stop();
    const old = this.ctx; this.ctx = null; this.mix?.dispose(); this.mix = null;
    await old?.close();
  }

  sync() { if (this.mix && store.project) this.mix.sync(store.project); }

  /** Posição atual na linha do tempo, derivada do relógio de áudio. */
  time() {
    if (this.state === 'stopped' || !this.segments.length) return this.position;
    const now = this.ctx.currentTime - (this.ctx.outputLatency || 0);
    let seg = this.segments[0];
    for (const s of this.segments) if (s.when <= now) seg = s;
    return seg.from + clamp(now - seg.when, 0, seg.to - seg.from);
  }

  async play({ from = this.position, when = null, view = null, loop = true, metronome = null, openEnded = false } = {}) {
    const token = ++this.token;
    await this.ensure();
    const p = store.project;
    if (!p || token !== this.token) return null;
    this.buffers = await loadBuffers(view || p);
    if (token !== this.token) return null;
    if (this.buffers.missing.length) emit('warn', this.buffers.missing[0]);
    this.halt();
    this.sync();
    const dur = projectDuration(p);
    const looping = loop && p.loop.on && p.loop.end - p.loop.start > 0.1;
    if (looping && (from >= p.loop.end - 0.01 || from < 0)) from = p.loop.start;
    if (!looping && !openEnded && dur > 0 && from >= dur - 0.01) from = 0;
    const start = Math.max(this.ctx.currentTime + 0.08, when ?? 0);
    this.opts = { view, looping, openEnded, metronome: metronome ?? p.metronome };
    this.state = 'playing'; this.segments = [];
    this.addSegment(from, looping ? p.loop.end : openEnded ? from + 86400 : Math.max(dur, from + (this.opts.metronome ? 86400 : 0.05)), start);
    this.nextBeat = Math.ceil((from * p.bpm) / 60 - 1e-6);
    this.beatSeg = 0;
    this.timer = setInterval(() => this.tick(), TICK);
    this.tick();
    emit('transport', this.state);
    return start;
  }

  addSegment(from, to, when) {
    const seg = { from, to, when };
    this.segments.push(seg);
    this.mix.schedule(this.opts.view || store.project, this.buffers, from, to, when, this.sources);
    return seg;
  }

  // O temporizador apenas antecipa agendamentos; o instante exato vem do relógio de áudio.
  tick() {
    if (this.state !== 'playing') return;
    const p = store.project, now = this.ctx.currentTime;
    const last = this.segments[this.segments.length - 1], lastEnd = last.when + (last.to - last.from);
    if (this.opts.looping && lastEnd - now < LOOKAHEAD) this.addSegment(p.loop.start, p.loop.end, lastEnd);
    if (this.opts.metronome) {
      const beat = 60 / p.bpm;
      for (;;) {
        const seg = this.segments[this.beatSeg];
        const pos = this.nextBeat * beat;
        if (pos >= seg.to - 1e-6) {
          if (this.beatSeg + 1 >= this.segments.length) break;
          this.beatSeg++; this.nextBeat = Math.ceil(this.segments[this.beatSeg].from / beat - 1e-6); continue;
        }
        const at = seg.when + pos - seg.from;
        if (at > now + LOOKAHEAD) break;
        // o clique atrasa junto com as faixas quando há efeitos que seguram o sinal
        if (at >= now) this.tickSound(at + this.mix.latency, this.nextBeat % p.beatsPerBar === 0);
        this.nextBeat++;
      }
    }
    if (!this.opts.looping && now > lastEnd + 0.25) this.stop(true);
  }

  tickSound(at, accent) {
    const o = this.ctx.createOscillator(), g = this.ctx.createGain();
    o.frequency.value = accent ? 1760 : 1175;
    g.gain.setValueAtTime(0, at); g.gain.linearRampToValueAtTime(accent ? 1 : 0.65, at + 0.001); g.gain.exponentialRampToValueAtTime(0.001, at + 0.05);
    o.connect(g); g.connect(this.click); o.start(at); o.stop(at + 0.06);
    const item = { src: o, g };
    this.sources.add(item); o.onended = () => { o.disconnect(); g.disconnect(); this.sources.delete(item); };
  }

  halt() {
    clearInterval(this.timer);
    for (const s of this.sources) { s.src.onended = null; try { s.src.stop(); } catch { /* já parado */ } s.src.disconnect(); s.g.disconnect(); }
    this.sources.clear();
    if (this.mix) for (const c of this.mix.channels.values()) { c.auto.gain.cancelScheduledValues(0); c.auto.gain.value = 1; }
  }

  pause() {
    if (this.state !== 'playing') return;
    const t = this.time(); this.token++; this.halt(); this.position = Math.max(0, t); this.state = 'stopped'; this.segments = [];
    emit('transport', this.state);
  }
  stop(ended = false) {
    this.token++;
    if (this.state === 'playing') { const t = this.time(); this.halt(); this.position = ended ? 0 : Math.max(0, t); this.segments = []; this.state = 'stopped'; emit('transport', this.state); }
  }
  async seek(t) {
    this.position = Math.max(0, t);
    if (this.state === 'playing') await this.play({ from: this.position, ...this.opts, loop: this.opts.looping });
    else emit('transport', this.state);
  }
  /** Reagenda após mudanças de regiões durante a reprodução. */
  async refresh() { if (this.state === 'playing' && !this.opts.openEnded) await this.play({ from: this.time() }); }

  /** Nível de pico e RMS (dBFS) de um analisador. */
  level(analyser) {
    if (!analyser) return { peak: -180, rms: -180 };
    const data = (analyser.meterData ||= new Float32Array(analyser.fftSize));
    analyser.getFloatTimeDomainData(data);
    let pk = 0, s = 0;
    for (let i = 0; i < data.length; i++) { const a = Math.abs(data[i]); if (a > pk) pk = a; s += a * a; }
    return { peak: gainToDb(pk), rms: gainToDb(Math.sqrt(s / data.length)) };
  }

  info() {
    const c = this.ctx;
    return c ? { sampleRate: c.sampleRate, state: c.state, baseLatency: c.baseLatency || 0, outputLatency: c.outputLatency || 0, effectLatency: this.mix?.latency || 0 } : null;
  }
}

export const engine = new Engine();
