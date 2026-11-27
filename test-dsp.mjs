// Testes sem navegador: node test-dsp.mjs   (o teste de MP3 usa o ffmpeg, se instalado)
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { analyze, loudness, encodeWav, decodeWav, peaksOf, reduceNoise, shiftVoice, findDelay, duckingPoints, truePeak, fft } from './dsp.js';
import { encodeMp3 } from './mp3-encoder.js';
import { makeZip, readZip } from './zip.js';
import { validateActions, applyActions, planLocal, PROFILES } from './ai-core.js';
import { newEffect, sanitize } from './effects.js';
import { ssmlBody, plainText, pronounce, splitSentences, assemble, newBlock, PROVIDERS } from './tts.js';
import { quantizeHit, stepTime, defaultBeat, ensureBeat, hitsOf } from './beat-core.js';

let passed = 0, failed = 0, skipped = 0;
async function test(name, fn) {
  try { const r = await fn(); if (r === 'skip') { skipped++; console.log('PULADO ', name); } else { passed++; console.log('ok     ', name); } }
  catch (e) { failed++; console.log('FALHOU ', name, '\n        ', e.message.split('\n').slice(0, 6).join('\n         ')); }
}
const near = (a, b, tol, what) => assert.ok(Math.abs(a - b) <= tol, `${what}: ${a} não está a ${tol} de ${b}`);
const SR = 48000;
const sine = (f, amp, secs, sr = SR) => Float32Array.from({ length: Math.round(secs * sr) }, (_, i) => amp * Math.sin((2 * Math.PI * f * i) / sr));
const noise = (amp, secs, seed = 7) => Float32Array.from({ length: Math.round(secs * SR) }, () => amp * ((seed = (seed * 16807) % 2147483647) / 1073741823.5 - 1));
const rms = (x, a = 0, b = x.length) => { let s = 0; for (let i = a; i < b; i++) s += x[i] * x[i]; return Math.sqrt(s / (b - a)); };
function dominant(x, sr = SR) {
  const n = 32768, re = new Float64Array(n), im = new Float64Array(n), from = Math.max(0, (x.length - n) >> 1);
  for (let i = 0; i < n; i++) re[i] = (x[from + i] || 0) * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n));
  fft(re, im);
  let best = 1, m = 0;
  for (let i = 1; i < n / 2; i++) { const p = re[i] ** 2 + im[i] ** 2; if (p > m) { m = p; best = i; } }
  return (best * sr) / n;
}

await test('WAV 16, 24 e 32 bits: ida e volta', () => {
  const ch = [sine(440, 0.7, 0.5), sine(660, 0.3, 0.5)];
  for (const [bits, tol] of [[16, 1 / 16000], [24, 1 / 4e6], [32, 1e-7]]) {
    const out = decodeWav(encodeWav(ch, SR, bits, false));
    assert.equal(out.sampleRate, SR); assert.equal(out.channels.length, 2); assert.equal(out.channels[0].length, ch[0].length);
    for (let c = 0; c < 2; c++) for (let i = 0; i < ch[c].length; i += 97) near(out.channels[c][i], ch[c][i], tol, `${bits} bits`);
  }
});

await test('Loudness BS.1770: seno 997 Hz estéreo a −23 dBFS ≈ −23 LUFS', () => {
  const x = sine(997, Math.pow(10, -23 / 20), 5);
  near(loudness([x, x], SR).integrated, -23, 0.2, 'LUFS');
  near(loudness([sine(997, 1, 5)], SR).integrated, -3.01, 0.2, 'LUFS mono');
});

await test('Pico real detecta pico entre amostras', () => {
  // seno em fs/4 com fase de 45°: as amostras ficam em 0,707 e o sinal real chega a 1
  const x = Float32Array.from({ length: 4800 }, (_, i) => Math.sin((Math.PI / 2) * i + Math.PI / 4));
  const tp = truePeak([x]);
  const db = tp > 0.5 ? 20 * Math.log10(tp) : tp;
  near(db, 0, 0.6, 'pico real em dB');
});

await test('Analisador: níveis, silêncio, clipping e ruído', () => {
  const x = new Float32Array(SR * 4);
  x.set(sine(300, 0.5, 2), SR);
  for (let k = 0; k < 4; k++) x.fill(1, SR * 2 + k * 3000, SR * 2 + k * 3000 + 40);
  const a = analyze([x], SR);
  near(a.peakDb, 0, 0.01, 'pico');
  assert.ok(a.clipEvents >= 4, 'clipping não detectado: ' + a.clipEvents);
  assert.ok(a.silenceRatio > 0.4 && a.silenceRatio < 0.6, 'silêncio ' + a.silenceRatio);
  assert.ok(Object.values(a.bandsDb).every(Number.isFinite));
  const s = analyze([new Float32Array(SR)], SR);
  assert.equal(s.lufs, -120); assert.equal(s.silenceRatio, 1); assert.equal(s.hum, null);
  assert.ok([...Object.values(s), ...Object.values(s.bandsDb)].every((v) => typeof v !== 'number' || Number.isFinite(v)), 'valores não finitos');
});

await test('Picos para a forma de onda', () => {
  const p = peaksOf([sine(100, 0.8, 1)]);
  assert.ok(p.length > 100);
});

await test('Redução de ruído baixa o chiado e preserva o tom', () => {
  const x = noise(0.03, 3), t = sine(440, 0.4, 3);
  for (let i = SR; i < x.length; i++) x[i] += t[i];
  const [y] = reduceNoise([x], SR, { amountDb: 24, profile: [0.1, 0.9] });
  assert.equal(y.length, x.length);
  const drop = 20 * Math.log10(rms(x, 4800, 40000) / rms(y, 4800, 40000));
  assert.ok(drop > 12, 'redução de apenas ' + drop.toFixed(1) + ' dB');
  near(20 * Math.log10(rms(y, SR * 2, SR * 2 + 20000) / rms(t, 0, 20000)), 0, 1, 'tom');
});

await test('Alteração de altura mantém a duração', () => {
  const x = sine(220, 0.5, 2);
  const [up] = shiftVoice([x], SR, { semitones: 12 });
  near(up.length, x.length, 2, 'duração');
  near(dominant(up), 440, 8, 'oitava acima');
  const [down] = shiftVoice([x], SR, { semitones: -5 });
  near(dominant(down), 220 * Math.pow(2, -5 / 12), 6, 'quarta abaixo');
});

await test('Medição de atraso encontra o deslocamento exato', () => {
  const ref = new Float32Array(4000); ref.set(noise(0.5, 2000 / SR, 3));
  const rec = noise(0.01, 1, 99); for (let i = 0; i < 4000; i++) rec[i + 1234] += ref[i] * 0.3;
  const r = findDelay(ref, rec, 5000);
  assert.equal(r.lag, 1234); assert.ok(r.confidence > 0.8);
});

await test('Ducking cria pontos só onde há voz', () => {
  const v = new Float32Array(SR * 6); v.set(sine(200, 0.3, 2), SR * 2);
  const pts = duckingPoints([v], SR, { amountDb: -10 });
  assert.equal(pts.length, 4); near(pts[1].t, 2, 0.06, 'início'); assert.equal(pts[1].db, -10); near(pts[2].t, 4, 0.06, 'fim');
});

await test('MP3 decodificado pelo ffmpeg: duração, alinhamento e fidelidade', () => {
  try { execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' }); } catch { return 'skip'; }
  const dir = mkdtempSync(join(tmpdir(), 'mp3-'));
  try {
    for (const [sr, kbps, channels] of [[44100, 192, 2], [48000, 320, 2], [44100, 128, 1], [32000, 96, 1]]) {
      const n = sr * 2, ch = Array.from({ length: channels }, (_, c) => Float32Array.from({ length: n }, (_, i) => 0.3 * Math.sin((2 * Math.PI * (330 + c * 110) * i) / sr) + 0.15 * Math.sin((2 * Math.PI * 2100 * i) / sr)));
      const f = join(dir, 'a.mp3'), w = join(dir, 'a.wav');
      writeFileSync(f, encodeMp3(ch, sr, kbps));
      execFileSync('ffmpeg', ['-y', '-v', 'error', '-i', f, '-c:a', 'pcm_f32le', w]);
      const d = decodeWav(new Uint8Array(readFileSync(w)));
      near(d.channels[0].length, n, 1, 'amostras');
      for (let c = 0; c < channels; c++) {
        let s = 0, e = 0;
        for (let i = 2000; i < n - 2000; i++) { s += ch[c][i] ** 2; e += (ch[c][i] - d.channels[c][i]) ** 2; }
        const snr = 10 * Math.log10(s / e);
        assert.ok(snr > 28, `${sr}/${kbps} canal ${c}: SNR ${snr.toFixed(1)} dB`);
      }
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

await test('ZIP: ida e volta e detecção de corrupção', async () => {
  const data = noise(1, 0.1);
  const blob = await makeZip([{ name: 'manifest.json', data: new TextEncoder().encode('{"a":"ção"}') }, { name: 'media/á.wav', data: new Uint8Array(data.buffer) }]);
  const map = await readZip(blob);
  assert.deepEqual([...map.keys()], ['manifest.json', 'media/á.wav']);
  assert.equal(await (await map.get('manifest.json').blob()).text(), '{"a":"ção"}');
  const bad = new Uint8Array(await blob.arrayBuffer()); bad[bad.length >> 1] ^= 255;
  await assert.rejects(async () => { const m = await readZip(new Blob([bad])); for (const e of m.values()) await e.blob(); });
});

const project = () => ({
  bpm: 100, tracks: [
    { id: 't1', name: 'Voz', type: 'voz', gain: 0, volume: 0, pan: 0, mute: false, sends: { reverb: -60, delay: -60 }, effects: [], regions: [{ id: 'r1', mediaId: 'm1', start: 0, offset: 0, duration: 3 }] },
    { id: 't2', name: 'Playback', type: 'playback', gain: 0, volume: 0, pan: 0, mute: false, frozen: null, sends: { reverb: -60, delay: -60 }, effects: [], regions: [] },
  ],
  master: { volume: 0, effects: [] }, buses: { reverb: { level: -60 }, delay: { level: 0 } },
});

await test('Validador da IA recusa o que não existe e limita valores', () => {
  const r = validateActions([
    { type: 'set_volume', track: 't1', value: 99 },
    { type: 'delete_track', track: 't1' },
    { type: 'set_effect', track: 't1', effect: 'autotune', params: { x: 1 } },
    { type: 'set_effect', track: 't1', effect: '__proto__', params: { x: 1 } },
    { type: 'set_effect', track: 't1', effect: 'peq', params: { p1Gain: 40, constructor: 2, lixo: 1 } },
    { type: 'set_volume', track: 'nao-existe', value: 0 },
    { type: 'set_volume', track: 't1', value: 'alto' },
    { type: 'set_pan', track: 'master', value: 0 },
    { type: 'set_send', track: 't1', send: 'chorus', value: -10 },
    null,
  ], project());
  assert.equal(r.valid.length, 2);
  assert.equal(r.rejected.length, 8);
  assert.equal(r.valid[0].value, 9);
  assert.deepEqual(r.valid[1].params, { p1Gain: 9 });
  assert.equal(validateActions('x', project()).valid.length, 0);
});

await test('Aplicar ações não toca em regiões e preserva efeitos do usuário', () => {
  const p = project(); p.tracks[0].effects.push(newEffect('reverb', { mix: 0.5 }));
  const regions = JSON.stringify(p.tracks.map((t) => t.regions));
  applyActions(p, validateActions([{ type: 'set_effect', track: 't1', effect: 'compressor', params: { ratio: 20 } }, { type: 'set_effect', track: 't1', effect: 'peq', params: { p1Gain: -3 } }, { type: 'set_send', track: 't1', send: 'reverb', value: -20 }], p).valid);
  assert.equal(JSON.stringify(p.tracks.map((t) => t.regions)), regions);
  assert.deepEqual(p.tracks[0].effects.map((e) => e.type), ['peq', 'compressor', 'reverb']);
  assert.equal(p.tracks[0].effects[1].params.ratio, 8);
  assert.equal(p.buses.reverb.level, 0);
});

await test('Regras locais geram somente ações válidas em todos os perfis', () => {
  const v = sine(300, 0.2, 3), n = noise(0.004, 3); for (let i = 0; i < v.length; i++) v[i] = (i > SR ? v[i] : 0) + n[i];
  const m = analyze([v], SR), analysis = { mix: m, tracks: { t1: m } };
  for (const id of Object.keys(PROFILES)) {
    const plan = planLocal(analysis, project(), id), checked = validateActions(plan.actions, project());
    assert.deepEqual(checked.rejected, [], id);
    assert.ok(checked.valid.some((a) => a.track === 'master'), id);
    if (id === 'master') assert.ok(checked.valid.every((a) => a.track === 'master'));
  }
});

await test('IA local: aponta graves em excesso, agressividade, compressão excessiva e conflito entre faixas', () => {
  const p = project(), base = p.tracks[0];
  p.tracks = ['a', 'b'].map((id, i) => ({ ...structuredClone(base), id, name: i ? 'Teclado' : 'Violão', type: i ? 'teclado' : 'violao', pan: 0, volume: 0 }));
  const boomy = sine(120, 0.5, 3), mid = sine(900, 0.01, 3), harsh = sine(3000, 0.3, 3);
  const mixIn = (...s) => Float32Array.from(s[0], (_, i) => s.reduce((t, x) => t + x[i], 0));
  for (const [signal, words] of [[mixIn(boomy, mid), ['excesso de graves', 'compressão', 'conflito']], [mixIn(harsh, mid), ['agressivos']]]) {
    const m = analyze([signal], SR), plan = planLocal({ mix: m, tracks: { a: m, b: m } }, p, 'musica');
    for (const w of words) assert.ok(plan.notes.some((n) => n.includes(w)), `${w}: ${plan.notes.join(' / ')}`);
    assert.deepEqual(validateActions(plan.actions, p).rejected, []);
  }
});

await test('Proxy do Gemini: exige origem e senha, limita operações e troca a chave no servidor', async () => {
  const { default: proxy } = await import('./proxy-cloudflare-worker.js');
  const env = { GEMINI_KEY: 'CHAVE-REAL', ACCESS_TOKEN: 'senha-do-proxy', ALLOWED_ORIGIN: 'https://eu.github.io' };
  const real = globalThis.fetch, sent = [];
  globalThis.fetch = async (url, o) => { sent.push([url, o]); return new Response('{"ok":true}', { headers: { 'Content-Type': 'application/json' } }); };
  try {
    const call = async (path, { method = 'POST', origin = env.ALLOWED_ORIGIN, token = env.ACCESS_TOKEN, body = '{}', e = env } = {}) =>
      proxy.fetch(new Request('https://p.workers.dev' + path, { method, headers: { Origin: origin, 'x-goog-api-key': token }, body: method === 'POST' ? body : undefined }), e);
    const gen = '/v1beta/models/gemini-3.8-flash:generateContent';
    assert.equal((await call(gen, { origin: 'https://outro.site' })).status, 403);
    assert.equal((await call(gen, { token: 'errada' })).status, 401);
    assert.equal((await call('/v1beta/files')).status, 404);
    assert.equal((await call(gen, { body: 'x'.repeat(3e6) })).status, 413);
    assert.equal((await call(gen, { e: {} })).status, 500);
    assert.equal((await call(gen, { method: 'OPTIONS' })).status, 204);
    assert.equal(sent.length, 0, 'pedido recusado chegou ao Google');
    const ok = await call(gen);
    assert.equal(ok.status, 200); assert.equal(ok.headers.get('Access-Control-Allow-Origin'), env.ALLOWED_ORIGIN);
    assert.equal(sent[0][1].headers['x-goog-api-key'], 'CHAVE-REAL');
    assert.ok(!(await ok.text()).includes('CHAVE-REAL'));
    assert.equal((await call('/v1beta/models', { method: 'GET' })).status, 200);
  } finally { globalThis.fetch = real; }
});

await test('Parâmetros fora da faixa são saneados', () => {
  const s = sanitize('compressor', { ratio: 1e9, threshold: NaN, attack: 'x' });
  assert.ok(Object.values(s).every((v) => typeof v !== 'number' || Number.isFinite(v)));
  assert.ok(s.ratio <= 20);
});

await test('Voz: pronúncia, ênfase, SSML escapado e corpos por provedor', () => {
  const block = { ...newBlock('O IBGE <diz> "sim" & pronto'), emphasis: [3], pitch: 2, rate: 1.2 };
  const dict = [{ from: 'IBGE', to: 'i bê gê é' }];
  assert.equal(plainText(block, dict), 'O i bê gê é <diz> "SIM" & pronto');
  const x = ssmlBody(block, dict);
  assert.ok(x.includes('<sub alias="i bê gê é">IBGE</sub>'), x);
  assert.ok(x.includes('<emphasis level="strong">&quot;sim&quot;</emphasis>'), x);
  assert.ok(x.includes('&lt;diz&gt;') && x.includes('&amp;'), x);
  assert.equal(pronounce('subIBGE', dict).length, 1, 'não deve trocar parte de palavra');
  const g = PROVIDERS.google.body({ block, voice: 'pt-BR-Neural2-A', dictionary: dict });
  assert.ok(g.input.ssml.startsWith('<speak><prosody')); assert.equal(g.audioConfig.speakingRate, 1.2);
  assert.ok(PROVIDERS.google.body({ block, voice: 'pt-BR-Chirp3-HD-Kore', dictionary: dict }).input.text);
  const az = PROVIDERS.azure.ssml({ block, voice: 'pt-BR-FranciscaNeural', dictionary: dict, style: 'comercial' });
  assert.ok(az.includes('mstts:express-as style="excited"') && az.includes('rate="120%"') && az.includes('pitch="+2st"'));
  assert.deepEqual(splitSentences('Um. Dois! Três?\nQuatro'), ['Um.', 'Dois!', 'Três?', 'Quatro']);
});

await test('Voz: montagem com pausas exatas', () => {
  const part = { pcm: new Float32Array(1000).fill(0.5), pause: 0.5, gain: 0 };
  const out = assemble([part, { ...part, pause: 0 }], 1000);
  assert.equal(out.length, 2500); assert.equal(out[1200], 0); assert.ok(out[2000] > 0.4);
});

await test('Sequenciador: quantização, swing e compatibilidade', () => {
  assert.deepEqual(quantizeHit(0.16, 120, 16, 1), { step: 1, nudge: 0 });
  assert.deepEqual(quantizeHit(1.99, 120, 16, 1), { step: 0, nudge: 0 });
  assert.equal(quantizeHit(0.3, 120, 16, 4).step, 4);
  assert.equal(quantizeHit(0.15, 120, 16, 0).nudge, 0.2);
  near(stepTime(1, 120, 1), 0.125 * 1.33, 1e-9, 'swing');
  const b = ensureBeat({ pads: [{ sound: 'laser' }], patterns: { A: { 0: { v: [1] } } } });
  assert.equal(b.pads.length, 16); assert.equal(b.pads[0].sound, 'laser'); assert.equal(hitsOf(b, 'A').length, 1);
  assert.equal(ensureBeat(null).pads.length, defaultBeat().pads.length);
});

console.log(`\n${passed} aprovados, ${failed} reprovados, ${skipped} pulados`);
process.exit(failed ? 1 : 0);
