// Gravação: captura crua em AudioWorklet, persistência contínua, overdub, punch, retorno e calibração.
import { engine } from './engine.js';
import { buildChain } from './effects.js';
import { media, kv, uid } from './storage.js';
import { store, emit, commit, newTrack, newRegion, carve, trackById, saveNow } from './store.js';
import { findDelay, dbToGain } from './dsp.js';
import { settings } from './prefs.js';

export const recorder = {
  state: 'idle', input: null, session: null,

  async devices() {
    const list = (await navigator.mediaDevices?.enumerateDevices?.()) || [];
    return { inputs: list.filter((d) => d.kind === 'audioinput'), outputs: list.filter((d) => d.kind === 'audiooutput') };
  },

  /** Abre a entrada física sem nenhum tratamento do navegador. */
  async openInput() {
    const ctx = await engine.ensure();
    const wanted = settings.inputId;
    if (this.input && this.input.wanted === wanted && this.input.ctx === ctx && this.input.track.readyState === 'live') return this.input;
    this.closeInput();
    if (!navigator.mediaDevices?.getUserMedia) throw new Error('O microfone só funciona em conexão segura (HTTPS) ou em localhost.');
    const audio = { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: { ideal: 32 } };
    if (wanted) audio.deviceId = { exact: wanted };
    let stream;
    try { stream = await navigator.mediaDevices.getUserMedia({ audio }); }
    catch (e) {
      const why = { NotAllowedError: 'Permissão de microfone negada. Libere o microfone nas configurações do site e tente de novo.', NotFoundError: 'Nenhum microfone foi encontrado.', OverconstrainedError: 'A entrada escolhida não está conectada. Escolha outra em Ajustes.', NotReadableError: 'O microfone está em uso por outro aplicativo.' };
      throw new Error(why[e.name] || `Não foi possível abrir o microfone (${e.name}).`);
    }
    const track = stream.getAudioTracks()[0], info = track.getSettings();
    const source = ctx.createMediaStreamSource(stream);
    const channels = Math.max(1, Math.min(32, info.channelCount || source.channelCount || 1));
    const capture = new AudioWorkletNode(ctx, 'studio-capture', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1], channelCount: channels, channelCountMode: 'explicit', channelInterpretation: 'discrete' });
    const sink = ctx.createGain(); sink.gain.value = 0;
    source.connect(capture); capture.connect(sink); sink.connect(ctx.destination);
    const splitter = ctx.createChannelSplitter(channels);
    source.connect(splitter);
    const analysers = Array.from({ length: channels }, (_, i) => { const a = ctx.createAnalyser(); a.fftSize = 1024; splitter.connect(a, i); return a; });
    this.input = { ctx, wanted, stream, track, source, capture, sink, splitter, analysers, channels, label: track.label || 'Microfone', latency: info.latency || 0, sampleRate: info.sampleRate };
    track.onended = () => { emit('warn', 'A entrada de áudio foi desconectada.'); if (this.state !== 'idle') this.stop().finally(() => this.closeInput()); else this.closeInput(); };
    emit('input', this.input);
    return this.input;
  },

  closeInput() {
    const i = this.input;
    if (!i) return;
    this.stopMonitor();
    i.track.onended = null;
    i.stream.getTracks().forEach((t) => t.stop());
    i.capture.port.postMessage({ cmd: 'close' });
    for (const n of [i.source, i.capture, i.sink, i.splitter, ...i.analysers]) n.disconnect();
    this.input = null;
    emit('input', null);
  },

  routes(track) {
    const n = this.input.channels;
    if (track.input === -1 && n > 1) return [0, 1];
    return [Math.min(Math.max(0, track.input), n - 1)];
  },

  /** Retorno no fone: volume próprio, nunca altera o que é gravado. */
  startMonitor(tracks) {
    this.stopMonitor();
    if (!settings.monitor || !this.input) return;
    const ctx = this.input.ctx;
    this.monitors = tracks.map((t) => {
      const level = ctx.createGain(); level.gain.value = dbToGain(settings.monitorDb);
      const ch = this.routes(t), merge = ctx.createChannelMerger(2);
      this.input.splitter.connect(merge, ch[0], 0); this.input.splitter.connect(merge, ch[ch.length - 1], 1);
      const chain = settings.monitorFx ? buildChain(ctx, t.effects) : null;
      merge.connect(level);
      if (chain) { level.connect(chain.input); chain.output.connect(engine.monitorBus); } else level.connect(engine.monitorBus);
      return { merge, level, chain, ch };
    });
  },
  setMonitorLevel(db) { for (const m of this.monitors || []) m.level.gain.value = dbToGain(db); },
  stopMonitor() {
    for (const m of this.monitors || []) {
      for (const c of m.ch) try { this.input?.splitter.disconnect(m.merge, c); } catch { /* já desconectado */ }
      m.merge.disconnect(); m.level.disconnect(); m.chain?.dispose();
    }
    this.monitors = [];
  },

  latencySeconds() {
    const c = engine.ctx;
    const auto = settings.measuredLatency ?? (c ? (c.baseLatency || 0) + (c.outputLatency || 0) + (this.input?.latency || 0) : 0);
    return Math.max(0, auto + (settings.latencyOffsetMs || 0) / 1000);
  },

  async start() {
    if (this.state !== 'idle') return;
    this.state = 'arming'; this.cancelled = false; emit('recording', this.state);
    const bail = () => { if (this.cancelled) throw new Error('A gravação foi cancelada.'); };
    try {
      engine.stop();
      const p = store.project;
      const input = await this.openInput();
      bail();
      let armed = p.tracks.filter((t) => t.armed);
      let fresh = null;
      if (!armed.length) { fresh = newTrack('voz'); fresh.armed = true; armed = [fresh]; }
      if (armed.some((t) => t.frozen)) throw new Error('Há uma faixa congelada armada. Descongele-a antes de gravar.');
      const used = new Map();
      for (const t of armed) for (const c of this.routes(t)) {
        if (used.has(c)) throw new Error(`“${used.get(c)}” e “${t.name}” usam a mesma entrada física. Este aparelho oferece ${input.channels} canal(is): arme uma faixa por entrada.`);
        used.set(c, t.name);
      }
      const ctx = input.ctx, sr = ctx.sampleRate;
      const punch = p.punch.on && p.punch.out - p.punch.in > 0.1 ? { ...p.punch } : null;
      const from = punch ? Math.max(0, punch.in - settings.preRoll) : engine.position;
      const regionStart = punch ? punch.in : from;
      const beat = 60 / p.bpm, countIn = settings.countInBars * p.beatsPerBar;
      const items = [];
      this.session = { items }; // permite descartar os arquivos se algo falhar daqui em diante
      for (const t of armed) {
        const ch = this.routes(t);
        const writer = await media.writer({ name: `${t.name} — ${new Date().toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })}`, sampleRate: sr, channels: ch.length, category: ['locucao', 'pregacao'].includes(t.type) ? 'Locuções' : 'Gravações' });
        items.push({ trackId: t.id, writer, ch, fresh: t === fresh ? t : null });
      }
      await kv.set('pendingRecording', { id: uid('rec'), projectId: p.id, regionStart, offset: regionStart - from, punch, items: items.map((i) => ({ trackId: i.trackId, mediaId: i.writer.id, fresh: i.fresh })) });
      bail();
      const view = structuredClone(p);
      for (const t of view.tracks) if (t.armed) carve(t, regionStart, punch ? punch.out : 1e7);

      const countStart = ctx.currentTime + 0.15, startAt = countStart + countIn * beat;
      const session = (this.session = { items, from, regionStart, punch, startAt, firstFrame: null, next: null, frames: 0, sr, done: null });
      input.capture.port.onmessage = (e) => this.onBlock(session, e.data);
      input.capture.port.postMessage({ cmd: 'start' });
      this.startMonitor(armed);
      engine.sync();
      for (let i = 0; i < countIn; i++) engine.tickSound(countStart + i * beat + engine.mix.latency, i % p.beatsPerBar === 0);
      // os cliques da contagem não podem ser cancelados pelo reinício da reprodução
      engine.sources.clear();
      engine.playbackLevel.gain.value = dbToGain(settings.playbackDb);
      const actual = await engine.play({ from, when: startAt, view, loop: false, openEnded: true });
      if (actual === null) this.cancelled = true;
      bail();
      session.startAt = actual;
      // efeitos como limiter e redução de ruído atrasam o que se ouve: a captura compensa junto
      session.latency = this.latencySeconds() + engine.mix.latency;
      session.firstFrame = Math.round((actual + session.latency) * sr);
      session.next = session.firstFrame;
      this.state = 'recording'; emit('recording', this.state);
      try { this.wake = await navigator.wakeLock?.request('screen'); } catch { /* opcional */ }
    } catch (e) {
      await this.discard();
      if (!this.cancelled) throw e;
    }
  },

  onBlock(s, msg) {
    if (msg.done) return s.done?.();
    if (s.firstFrame === null) { (s.early ||= []).push(msg); return; }
    if (s.early) { const e = s.early; s.early = null; for (const m of e) this.onBlock(s, m); }
    let { frame, data } = msg;
    const len = data[0].length;
    if (frame + len <= s.next) return;
    const skip = Math.max(0, s.next - frame);
    const gap = Math.max(0, frame - s.next);
    for (const it of s.items) {
      if (gap) it.writer.write(it.ch.map(() => new Float32Array(gap))); // preserva a sincronia
      it.writer.write(it.ch.map((c) => (data[c] || data[0]).slice(skip)));
      if (it.writer.error && !s.failed) { s.failed = it.writer.error; emit('error', it.writer.error); setTimeout(() => this.stop()); }
    }
    s.next = frame + len;
    s.frames = s.next - s.firstFrame;
    if (s.punch && !s.stopping && s.from + s.frames / s.sr > s.punch.out + 0.25) { s.stopping = true; setTimeout(() => this.stop()); }
  },

  /** Tempo gravado desde o ponto de início, em segundos. */
  elapsed() { return this.session ? Math.max(0, this.session.frames / this.session.sr) : 0; },

  async stop() {
    if (this.state === 'arming') { this.cancelled = true; return; }
    if (this.state !== 'recording') return;
    this.state = 'saving'; emit('recording', this.state);
    const s = this.session;
    try {
      await new Promise((resolve) => {
        s.done = resolve;
        this.input?.capture.port.postMessage({ cmd: 'stop' });
        setTimeout(resolve, 1500);
      });
      engine.pause();
      const made = [];
      for (const it of s.items) {
        const meta = await it.writer.close();
        const offset = s.regionStart - s.from;
        let dur = meta.duration - offset;
        if (s.punch) dur = Math.min(dur, s.punch.out - s.punch.in);
        if (dur < 0.05) { await media.remove(meta.id); continue; }
        made.push({ ...it, meta, offset, dur });
      }
      if (made.length) {
        commit('Gravação', (p) => {
          for (const m of made) {
            let t = trackById(m.trackId, p);
            if (!t) { t = m.fresh || newTrack('voz'); t.id = m.trackId; p.tracks.push(t); }
            carve(t, s.regionStart, s.regionStart + m.dur);
            t.regions.push(newRegion(m.meta.id, s.regionStart, m.dur, { offset: m.offset, name: m.meta.name, fadeIn: 0.008, fadeOut: 0.008 }));
            t.regions.sort((a, b) => a.start - b.start);
          }
        }, { kind: 'structure' });
        store.selection = { trackId: made[0].trackId, regionId: null }; emit('selection');
        await saveNow();
      } else emit('warn', 'Gravação muito curta: nada foi salvo.');
      await kv.del('pendingRecording');
      engine.position = s.regionStart;
      return made.length;
    } finally { this.release(); }
  },

  release() {
    this.stopMonitor();
    if (engine.playbackLevel) engine.playbackLevel.gain.value = 1;
    this.wake?.release().catch(() => {}); this.wake = null;
    if (this.input) this.input.capture.port.onmessage = null;
    if (!settings.keepInputOpen) this.closeInput();
    this.session = null; this.state = 'idle';
    emit('recording', this.state); emit('transport', engine.state);
  },

  async discard() {
    engine.stop();
    for (const it of this.session?.items || []) await it.writer.abort().catch(() => {});
    await kv.del('pendingRecording').catch(() => {});
    this.release();
  },

  /** Recupera uma gravação interrompida (app fechado, bateria, falha). */
  async recover(pending, project) {
    let count = 0;
    for (const it of pending.items) {
      const meta = await media.repair(it.mediaId);
      if (!meta) continue;
      let t = trackById(it.trackId, project);
      if (!t) { t = { ...(it.fresh || newTrack('voz')), id: it.trackId, regions: [] }; project.tracks.push(t); }
      let dur = meta.duration - pending.offset;
      if (pending.punch) dur = Math.min(dur, pending.punch.out - pending.punch.in);
      if (dur < 0.05 || t.regions.some((r) => r.mediaId === meta.id)) continue;
      carve(t, pending.regionStart, pending.regionStart + dur);
      t.regions.push(newRegion(meta.id, pending.regionStart, dur, { offset: pending.offset, name: meta.name + ' (recuperada)' }));
      t.regions.sort((a, b) => a.start - b.start);
      count++;
    }
    await kv.del('pendingRecording');
    return count;
  },

  /** Mede a latência real tocando um sinal e captando-o pelo microfone (use sem fones ou com o fone junto ao microfone). */
  async calibrate() {
    if (this.state !== 'idle') throw new Error('Pare a gravação antes de calibrar.');
    engine.stop();
    const input = await this.openInput(), ctx = input.ctx, sr = ctx.sampleRate;
    const ref = new Float32Array(Math.round(sr * 0.04));
    let seed = 7;
    for (let i = 0; i < ref.length; i++) { seed = (seed * 16807) % 2147483647; ref[i] = (seed / 1073741823.5 - 1) * 0.6; }
    const buf = ctx.createBuffer(1, ref.length, sr); buf.copyToChannel(ref, 0);
    const blocks = [];
    await new Promise((resolve) => {
      input.capture.port.onmessage = (e) => (e.data.done ? resolve() : blocks.push(e.data));
      input.capture.port.postMessage({ cmd: 'start' });
      const at = ctx.currentTime + 0.25;
      const src = ctx.createBufferSource(); src.buffer = buf; src.connect(ctx.destination); src.start(at);
      this.calibAt = Math.round(at * sr);
      setTimeout(() => { input.capture.port.postMessage({ cmd: 'stop' }); setTimeout(resolve, 800); }, 1400);
    });
    input.capture.port.onmessage = null;
    if (!settings.keepInputOpen) this.closeInput();
    const rec = new Float32Array(sr);
    for (const b of blocks) { const at = b.frame - this.calibAt; if (at < rec.length && at + b.data[0].length > 0) rec.set(b.data[0].subarray(Math.max(0, -at), Math.min(b.data[0].length, rec.length - at)), Math.max(0, at)); }
    const r = findDelay(ref, rec, Math.round(sr * 0.6));
    if (r.confidence < 0.2 || r.level < 0.001) throw new Error('O sinal de teste não foi captado com clareza. Aumente o volume, tire os fones e aproxime o microfone do alto-falante.');
    return { seconds: r.lag / sr, confidence: r.confidence };
  },
};
