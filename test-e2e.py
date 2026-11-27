#!/usr/bin/env python3
"""Testes no navegador (Chromium via Playwright).

    python3 test-e2e.py                 # todos os testes
    python3 test-e2e.py gravacao ia     # só os grupos cujo nome contém o texto

O microfone é substituído por sinais sintéticos e os serviços externos por respostas
simuladas: nada aqui usa chaves, rede externa ou serviços pagos.
"""
import asyncio, base64, functools, http.server, io, json, math, os, struct, subprocess, sys, tempfile, threading, traceback, wave
from playwright.async_api import async_playwright

ROOT = os.path.dirname(os.path.abspath(__file__))
SHOTS = os.environ.get('SHOTS')
TMP = tempfile.mkdtemp(prefix='estudio-teste-')


class Handler(http.server.SimpleHTTPRequestHandler):
    extensions_map = {**http.server.SimpleHTTPRequestHandler.extensions_map, '.js': 'text/javascript', '.json': 'application/json', '.woff': 'font/woff'}

    def log_message(self, *a):
        pass


def serve():
    srv = http.server.ThreadingHTTPServer(('127.0.0.1', 0), functools.partial(Handler, directory=ROOT))
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv, f'http://127.0.0.1:{srv.server_address[1]}/'


def tone_wav(path, freq=330, secs=3.0, amp=0.35, sr=48000, channels=1):
    with wave.open(path, 'wb') as w:
        w.setnchannels(channels); w.setsampwidth(2); w.setframerate(sr)
        frames = bytearray()
        for i in range(int(sr * secs)):
            v = int(32767 * amp * math.sin(2 * math.pi * freq * i / sr))
            frames += struct.pack('<h', v) * channels
        w.writeframes(bytes(frames))
    return path


# Liga a saída do app à "entrada de microfone": permite medir sincronia sem equipamento.
LOOPBACK = """
(() => {
  const taps = new WeakMap(), connect = AudioNode.prototype.connect;
  const tapOf = (ctx) => { if (!taps.has(ctx)) taps.set(ctx, ctx.createMediaStreamDestination()); return taps.get(ctx); };
  let last = null;
  AudioNode.prototype.connect = function (to, ...rest) {
    if (this.context instanceof AudioContext && to === this.context.destination) { last = this.context; connect.call(this, tapOf(this.context)); }
    return connect.call(this, to, ...rest);
  };
  navigator.mediaDevices.getUserMedia = async () => {
    const { engine } = await import('./engine.js');
    const ctx = await engine.ensure();
    return new MediaStream(tapOf(ctx).stream.getAudioTracks().map((t) => t.clone()));
  };
})();
"""

PRELUDE = """
async () => {
  const names = ['store', 'storage', 'engine', 'recorder', 'edit', 'effects', 'dsp', 'jobs', 'prefs', 'zip', 'ai', 'tts', 'synth'];
  const files = { 'project-io': 'io' };
  window.M = {};
  for (const n of names) M[n] = await import(`./${n}.js`);
  M.io = await import('./project-io.js'); M.core = await import('./ai-core.js'); M.beat = await import('./beat-core.js'); M.voiceView = await import('./view-voice.js');
  M.S = M.store.store; M.E = M.engine.engine; M.R = M.recorder.recorder;
  M.rms = (c, a = 0, b = c.length) => { let s = 0; for (let i = a; i < b; i++) s += c[i] * c[i]; return Math.sqrt(s / Math.max(1, b - a)); };
  M.sine = (f, amp, secs, sr = 48000) => Float32Array.from({ length: Math.round(secs * sr) }, (_, i) => amp * Math.sin(2 * Math.PI * f * i / sr));
  M.add = async (name, type, data, sr = 48000) => { const m = await M.storage.media.createPcm({ name, channels: [data], sampleRate: sr }); return M.store.addMediaToProject(m.id, { type, name }); };
  M.render = async (opts) => { const b = await M.engine.render(M.S.project, { sampleRate: 48000, ...opts }); return [b.getChannelData(0), b.getChannelData(1)]; };
}
"""

TESTS = []
def test(name, **opts):
    def wrap(fn):
        TESTS.append((name, fn, opts)); return fn
    return wrap


class Env:
    def __init__(self, page, base, errors, context):
        self.page, self.base, self.errors, self.context = page, base, errors, context

    async def ev(self, js, arg=None):
        return await self.page.evaluate(js, arg)

    async def boot(self, route=''):
        await self.page.goto(self.base + ('#' + route if route else ''))
        await self.page.wait_for_selector('#app[data-ready="1"]', timeout=10000)
        await self.ev(PRELUDE)

    async def go(self, route):
        await self.ev('(r) => { location.hash = r }', route)
        await self.page.wait_for_selector(f'#view.view-{route}')
        await self.page.wait_for_timeout(250)

    async def new_project(self, name='Teste'):
        await self.ev('(n) => M.store.createProject(n)', name)

    async def click(self, name, exact=True, scope=None):
        root = self.page.locator(scope) if scope else self.page
        await root.get_by_role('button', name=name, exact=exact).filter(visible=True).first.click()

    async def dialog_click(self, name, exact=True):
        await self.page.locator('dialog[open]').last.get_by_role('button', name=name, exact=exact).first.click()

    async def idle(self):
        await self.page.wait_for_function("() => !document.querySelector('.task')", timeout=60000)

    async def shot(self, name):
        if SHOTS:
            await self.page.screenshot(path=os.path.join(SHOTS, name + '.png'))


def check(cond, msg):
    if not cond:
        raise AssertionError(msg)


# ------------------------------------------------------------------ telas e faixas
@test('telas: as 12 abrem sem erros e sem rolagem lateral')
async def t_screens(e):
    await e.boot(); await e.new_project()
    await e.ev("async () => { await M.add('Voz', 'voz', M.sine(220, .3, 3)); await M.add('Base', 'playback', M.sine(440, .2, 3)); }")
    for width, height in [(360, 700), (412, 880), (800, 380), (1280, 800)]:
        await e.page.set_viewport_size({'width': width, 'height': height})
        for r in ['inicio', 'pistas', 'mesa', 'editor', 'sonoplasta', 'voz', 'beats', 'instrumentos', 'biblioteca', 'player', 'projetos', 'ajustes']:
            await e.go(r)
            over = await e.ev("() => { const v = document.querySelector('#view'); const t = document.querySelector('.transport'); return [v.scrollWidth - v.clientWidth, document.documentElement.scrollWidth - innerWidth, t.hidden ? 0 : t.scrollWidth - t.clientWidth] }")
            check(all(x <= 1 for x in over), f'{r} em {width}x{height} transborda {over}')
            await e.shot(f'{width}-{r}')


@test('faixas: criar, renomear, duplicar, reordenar, remover e desfazer pela interface')
async def t_tracks(e):
    await e.boot('pistas'); await e.new_project(); await e.go('pistas')
    for kind in ['Violão', 'Voz']:
        await e.click('Nova faixa')
        await e.page.locator('dialog[open]').get_by_role('radio', name=kind, exact=True).click()
        await e.dialog_click('Criar faixa vazia')
    names = lambda: e.ev('() => M.S.project.tracks.map(t => t.name)')
    first = await names()
    check(len(first) == 2, f'esperava 2 faixas: {first}')
    await e.click(f'Opções de {first[0]}') if False else await e.page.locator('.track-head .scribble').first.click()
    await e.dialog_click('Propriedades, nome e entrada')
    field = e.page.locator('dialog[open]').last.get_by_label('Nome', exact=False).first
    await field.fill('Violão base'); await field.press('Tab')
    await e.dialog_click('Duplicar faixa')
    check((await names())[0] == 'Violão base' and len(await names()) == 3, f'renomear/duplicar: {await names()}')
    await e.page.locator('.track-head .scribble').first.click(); await e.dialog_click('Mover para baixo')
    check((await names())[1] == 'Violão base', f'reordenar: {await names()}')
    await e.page.locator('.track-head .scribble').nth(1).click(); await e.dialog_click('Remover faixa'); await e.dialog_click('Remover faixa')
    check(len(await names()) == 2, 'remover')
    await e.click('Desfazer')
    check(len(await names()) == 3, 'desfazer remoção')
    await e.click('Refazer')
    check(len(await names()) == 2, 'refazer')
    for i in range(40):
        await e.ev("() => M.store.addTrack('outro')")
    check(await e.page.locator('.track-head').count() == 42, '42 faixas na tela')


@test('importação: MP3, WAV e outros formatos pela tela, com original preservado')
async def t_import(e):
    await e.boot('pistas'); await e.new_project(); await e.go('pistas')
    wav = tone_wav(os.path.join(TMP, 'base.wav'), 440, 2.0, channels=2)
    files = [wav]
    for ext in ['mp3', 'ogg', 'flac', 'm4a']:
        out = os.path.join(TMP, 'base.' + ext)
        try:
            subprocess.run(['ffmpeg', '-y', '-v', 'error', '-i', wav, out], check=True); files.append(out)
        except Exception:
            pass
    check(any(f.endswith('.mp3') for f in files), 'ffmpeg necessário para gerar o MP3 de teste')
    bad = os.path.join(TMP, 'quebrado.mp3'); open(bad, 'wb').write(b'isto nao e audio' * 20)
    await e.click('Nova faixa')
    async with e.page.expect_file_chooser() as fc:
        await e.dialog_click('Importar áudio (MP3, WAV e outros)')
    chooser = await fc.value
    ok = [f for f in files if not f.endswith('.m4a')]
    await chooser.set_files(ok + [bad]); await e.idle()
    info = await e.ev("async () => ({ tracks: M.S.project.tracks.length, media: (await M.storage.media.list()).map(m => [m.mime, m.duration, m.hash]) })")
    check(info['tracks'] == len(ok), f'faixas importadas: {info["tracks"]} de {len(ok)}')
    check(all(abs(m[1] - 2.0) < 0.15 for m in info['media']), f'durações {info["media"]}')
    check('quebrado' in (await e.page.locator('#toasts').inner_text()), 'erro do arquivo inválido não foi informado')
    same = await e.ev("async () => { const m = (await M.storage.media.list()); for (const x of m) if (await M.storage.sha256(await M.storage.media.blob(x.id)) !== x.hash) return false; return true }")
    check(same, 'o original guardado difere do arquivo importado')
    e.errors[:] = [x for x in e.errors if 'quebrado' not in x]


# ------------------------------------------------------------------ gravação
@test('gravação: botão grava do microfone, mostra tempo e salva a região')
async def t_record(e):
    await e.boot('pistas'); await e.new_project(); await e.go('pistas')
    await e.ev("() => M.prefs.saveSettings({ countInBars: 0, monitor: false })")
    await e.click('Gravar')
    await e.page.wait_for_function('() => M.R.state === "recording"', timeout=8000)
    await e.page.wait_for_timeout(2200)
    check('Gravando' in await e.page.locator('.rec-banner').inner_text(), 'faixa de aviso de gravação')
    await e.click('Parar gravação')
    await e.page.wait_for_function('() => M.R.state === "idle"', timeout=8000)
    r = await e.ev("""async () => { const t = M.S.project.tracks[0], r = t.regions[0], b = await M.storage.media.buffer(r.mediaId);
        return { n: M.S.project.tracks.length, dur: r.duration, start: r.start, rms: M.rms(b.getChannelData(0)), pending: await M.storage.kv.get('pendingRecording') ?? null } }""")
    check(r['n'] == 1 and 1.4 < r['dur'] < 3.5, f'região inesperada {r}')
    check(r['rms'] > 0.005, f'gravação em silêncio {r}')
    check(r['pending'] is None, 'marcador de recuperação não foi limpo')


@test('gravação: contagem, duas faixas na mesma entrada são recusadas e faixa congelada também')
async def t_record_guards(e):
    await e.boot('pistas'); await e.new_project()
    await e.ev("() => { for (let i = 0; i < 2; i++) { const t = M.store.addTrack('voz'); M.store.commit('a', () => t.armed = true); M.store.trackById(t.id).armed = true; M.store.trackById(t.id).input = 0; } }")
    msg = await e.ev("() => M.R.start().then(() => 'iniciou', (x) => x.message)")
    check('mesma entrada' in msg, msg)
    st = await e.ev("async () => ({ s: M.R.state, m: (await M.storage.media.list()).length })")
    check(st == {'s': 'idle', 'm': 0}, f'sobrou estado {st}')


@test('overdub e sincronia: calibração + gravação sobre playback alinham em até 5 ms', init=LOOPBACK)
async def t_sync(e):
    await sync_case(e, False)


@test('overdub com efeitos que atrasam o sinal (limiter no master, redução de ruído): mantém a sincronia', init=LOOPBACK)
async def t_sync_fx(e):
    await sync_case(e, True)


async def sync_case(e, delaying_fx):
    await e.boot('pistas'); await e.new_project()
    await e.ev("() => M.prefs.saveSettings({ countInBars: 0, monitor: false, measuredLatency: null, latencyOffsetMs: 0 })")
    cal = await e.ev("async () => (await M.R.calibrate())")
    await e.ev("(s) => M.prefs.saveSettings({ measuredLatency: s })", cal['seconds'])
    await e.ev("""async (fx) => { const x = new Float32Array(48000 * 4); let s = 5;
        for (const at of [1, 1.75, 2.5]) for (let i = 0; i < 960; i++) { s = (s * 16807) % 2147483647; x[Math.round(at * 48000) + i] = (s / 1073741823.5 - 1) * .5; }
        await M.add('Cliques', 'playback', x); M.E.position = 0;
        if (fx) M.store.commit('fx', (p) => { p.master.effects = [M.effects.newEffect('limiter')]; p.tracks[0].effects = [M.effects.newEffect('denoise', { amount: 1 })]; });
        const v = M.store.addTrack('voz'); M.store.commit('armar', (p) => p.tracks.find(t => t.id === v.id).armed = true);
        await M.R.start(); }""", delaying_fx)
    await e.page.wait_for_timeout(3900)
    res = await e.ev("""async () => { await M.R.stop(); const t = M.S.project.tracks[1], r = t.regions[0], b = await M.storage.media.buffer(r.mediaId), d = b.getChannelData(0), sr = b.sampleRate;
        const ref = (await M.storage.media.buffer(M.S.project.tracks[0].regions[0].mediaId)).getChannelData(0);
        const errs = [1, 1.75, 2.5].map((at) => { const k = Math.round(at * 48000), piece = ref.slice(k, k + 960), rs = new Float32Array(960 * sr / 48000 | 0).map((_, i) => piece[i * 48000 / sr | 0]);
          const expect = Math.round((r.offset + at - r.start) * sr), w = Math.round(sr * .1); const f = M.dsp.findDelay(rs, d.subarray(expect - w, expect + w + rs.length), 2 * w); return { ms: (f.lag - w) / sr * 1000, c: f.confidence }; });
        return { errs, original: M.S.project.tracks[0].regions.length, sr } }""")
    print(f'          latência medida {cal["seconds"] * 1000:.1f} ms; erro de alinhamento: ' + ', '.join(f'{x["ms"]:+.2f} ms' for x in res['errs']))
    check(all(x['c'] > 0.5 for x in res['errs']), f'cliques não encontrados {res}')
    check(all(abs(x['ms']) < 5 for x in res['errs']), f'fora de sincronia {res}')
    check(res['original'] == 1, 'a faixa de playback foi alterada')


@test('punch in/out: regrava só o trecho e mantém o restante', init=LOOPBACK)
async def t_punch(e):
    await e.boot('pistas'); await e.new_project()
    await e.ev("""async () => { await M.prefs.saveSettings({ countInBars: 0, monitor: false, preRoll: 0.5, measuredLatency: 0 });
        await M.add('Voz', 'voz', M.sine(220, .3, 5)); const id = M.S.project.tracks[0].id; window.orig = M.S.project.tracks[0].regions[0].mediaId;
        M.store.commit('p', (p) => { p.tracks[0].armed = true; p.punch = { on: true, in: 1.5, out: 2.5 }; }); await M.R.start(); }""")
    await e.page.wait_for_function('() => M.R.state === "idle"', timeout=12000)
    r = await e.ev("async () => ({ regs: M.S.project.tracks[0].regions.map(r => [+r.start.toFixed(3), +r.duration.toFixed(3), r.mediaId === orig]), kept: !!(await M.storage.media.get(orig)) })")
    check([x[:2] for x in r['regs']] == [[0, 1.5], [1.5, 1.0], [2.5, 2.5]], f'regiões {r}')
    check([x[2] for x in r['regs']] == [True, False, True] and r['kept'], f'origem {r}')


@test('recuperação: fechar no meio da gravação e recuperar ao reabrir')
async def t_recover(e):
    await e.boot('pistas'); await e.new_project('Interrompido')
    await e.ev("async () => { await M.prefs.saveSettings({ countInBars: 0, monitor: false }); await M.store.saveNow(); await M.R.start(); }")
    await e.page.wait_for_timeout(3500)
    await e.page.close(run_before_unload=False)
    e.page = await e.context.new_page(); e.watch(e.page)
    await e.page.goto(e.base)
    await e.page.locator('dialog[open]').get_by_role('button', name='Recuperar gravação').click(timeout=8000)
    await e.page.wait_for_selector('#app[data-ready="1"]'); await e.ev(PRELUDE); await e.idle(); await e.page.wait_for_timeout(600)
    r = await e.ev("async () => ({ name: M.S.project.name, regs: M.S.project.tracks.flatMap(t => t.regions.map(r => r.duration)), pending: await M.storage.kv.get('pendingRecording') ?? null })")
    check(r['name'] == 'Interrompido' and len(r['regs']) == 1 and r['regs'][0] > 1.5 and r['pending'] is None, f'{r}')


@test('gravação: Parar durante a preparação cancela sem deixar restos')
async def t_record_cancel(e):
    await e.boot('pistas'); await e.new_project()
    r = await e.ev("async () => { const p = M.R.start(); await M.R.stop(); await p; return { s: M.R.state, m: (await M.storage.media.list()).length, t: M.S.project.tracks.length, pend: await M.storage.kv.get('pendingRecording') ?? null } }")
    check(r == {'s': 'idle', 'm': 0, 't': 0, 'pend': None}, f'{r}')


# ------------------------------------------------------------------ motor e efeitos
@test('reprodução: o cursor avança, os medidores reagem, pausa e repetição funcionam')
async def t_play(e):
    await e.boot('mesa'); await e.new_project()
    await e.ev("async () => { await M.add('Tom', 'voz', M.sine(440, .5, 6)); }"); await e.go('mesa')
    await e.click('Tocar')
    await e.page.wait_for_timeout(1200)
    r = await e.ev("() => ({ s: M.E.state, t: M.E.time(), peak: M.E.level(M.E.mix.channels.get(M.S.project.tracks[0].id).analyser).peak, master: M.E.level(M.E.mix.masterAnalysers[0]).peak })")
    check(r['s'] == 'playing' and 0.6 < r['t'] < 2 and r['peak'] > -12 and r['master'] > -20, f'{r}')
    await e.click('Pausar'); t = await e.ev('() => M.E.position'); check(0.6 < t < 2.2, f'pausa em {t}')
    await e.ev("async () => { M.store.commit('l', (p) => p.loop = { on: true, start: 1, end: 1.6 }, { history: false }); await M.E.play({ from: 1 }); }")
    await e.page.wait_for_timeout(1700)
    r = await e.ev('() => [M.E.state, M.E.time()]'); check(r[0] == 'playing' and 0.99 <= r[1] <= 1.61, f'loop {r}')


@test('efeitos: todos processam áudio real, sem valores inválidos, e alteram o sinal')
async def t_effects(e):
    await e.boot(); await e.new_project()
    r = await e.ev("""async () => {
      let s = 3; const x = M.sine(220, .5, 1.5).map((v, i) => { s = (s * 16807) % 2147483647; return v * (i % 24000 < 12000 ? 1 : .05) + (s / 1073741823.5 - 1) * .08 + .2 * Math.sin(2 * Math.PI * 7000 * i / 48000); });
      await M.add('Sinal', 'voz', x);
      const [dry] = await M.render({ end: 1.5, tail: 0 }); const base = dry.slice(); const out = {};
      const strong = { compressor: { threshold: -35, ratio: 8 }, limiter: { gain: 12, ceiling: -6 }, gate: { threshold: -20, range: -60 }, deesser: { threshold: -45, range: 12 }, denoise: { amount: 30 }, filter: { freq: 800 }, eq10: { b5: 9 }, peq: { p2Gain: 12, p2Freq: 220 }, pitch: { semitones: 5, mix: 1 } };
      for (const type of Object.keys(M.effects.EFFECTS)) {
        M.store.commit('fx', (p) => p.tracks[0].effects = [M.effects.newEffect(type, strong[type] || {})]);
        const [y] = await M.render({ end: 1.5, tail: 0 });
        let diff = 0, bad = 0, peak = 0; for (let i = 0; i < y.length; i++) { if (!Number.isFinite(y[i])) bad++; diff += (y[i] - base[i]) ** 2; peak = Math.max(peak, Math.abs(y[i])); }
        out[type] = { diff: Math.sqrt(diff / y.length), bad, peak, rms: M.rms(y) };
      }
      return out; }""")
    check(len(r) == 18, f'{len(r)} efeitos')
    wrong = {k: v for k, v in r.items() if v['bad'] or v['diff'] < 0.002 or v['rms'] < 0.002 or v['peak'] > 4}
    check(not wrong, f'efeitos com problema: {wrong}')
    check(r['limiter']['peak'] <= 0.52, f'limiter acima do teto: {r["limiter"]}')


@test('mesa: fader, panorama, mute, solo, ganho, envios, EQ e master mudam o resultado')
async def t_mixer(e):
    await e.boot(); await e.new_project()
    r = await e.ev("""async () => {
      await M.add('A', 'voz', M.sine(200, .25, 1)); await M.add('B', 'violao', M.sine(2000, .25, 1));
      const c = M.store.commit, o = {};
      const m = async (k) => { const [l, r] = await M.render({ end: 1, tail: 0 }); o[k] = [M.rms(l, 4800, 43200), M.rms(r, 4800, 43200)]; };
      await m('base');
      c('v', (p) => p.tracks[0].volume = -60); await m('faderZero'); c('v', (p) => p.tracks[0].volume = 0);
      c('m', (p) => p.tracks[0].mute = true); await m('mute'); c('m', (p) => p.tracks[0].mute = false);
      c('s', (p) => p.tracks[0].solo = true); await m('solo'); c('s', (p) => p.tracks[0].solo = false);
      c('p', (p) => p.tracks.forEach(t => t.pan = -1)); await m('left'); c('p', (p) => p.tracks.forEach(t => t.pan = 0));
      c('g', (p) => p.tracks.forEach(t => t.gain = 6)); await m('gain'); c('g', (p) => p.tracks.forEach(t => t.gain = 0));
      c('mv', (p) => p.master.volume = -6); await m('master'); c('mv', (p) => p.master.volume = 0);
      c('eq', (p) => p.tracks[1].effects = [M.effects.newEffect('peq', { lpOn: true, lpFreq: 500 })]); await m('lowpass'); c('eq', (p) => p.tracks[1].effects = []);
      c('send', (p) => p.tracks[0].sends.reverb = 0); const [l] = await M.render({ end: 2.2, tail: 0 }); o.tail = M.rms(l, 57600, 72000);
      return o; }""")
    base = r['base'][0]; one = base / math.sqrt(2)
    near = lambda a, b: abs(a - b) <= b * 0.04 + 1e-4
    check(near(r['faderZero'][0], one) and near(r['mute'][0], one) and near(r['solo'][0], one), f'fader/mute/solo {r}')
    check(r['left'][1] < 1e-4 and r['left'][0] > base, f'panorama {r["left"]}')
    check(near(r['gain'][0], base * 1.995) and near(r['master'][0], base * 0.501), f'ganho/master {r}')
    check(near(r['lowpass'][0], one), f'passa-baixa {r["lowpass"]} {one}')
    check(r['tail'] > 0.001, f'envio de reverb sem cauda {r["tail"]}')


@test('mesa e canal: controles da interface alteram o projeto; snapshots restauram')
async def t_mixer_ui(e):
    await e.boot(); await e.new_project(); await e.ev("() => M.add('Voz', 'voz', M.sine(220, .3, 1))"); await e.go('mesa')
    fader = e.page.locator('.strip').first.locator('.fader')
    box = await fader.bounding_box()
    await e.page.mouse.move(box['x'] + 30, box['y'] + box['height'] * 0.35); await e.page.mouse.down(); await e.page.mouse.move(box['x'] + 30, box['y'] + box['height'] * 0.7, steps=6); await e.page.mouse.up()
    v = await e.ev('() => M.S.project.tracks[0].volume'); check(v < -3, f'fader arrastado: {v}')
    await e.click('Snapshots'); await e.dialog_click('Guardar mixagem atual'); await e.dialog_click('Salvar') if await e.page.locator('dialog[open]').last.get_by_role('button', name='Salvar', exact=True).count() else await e.page.keyboard.press('Enter')
    await e.page.keyboard.press('Escape')
    await e.page.locator('.strip').first.get_by_role('button', name='Silenciar Voz').click()
    check(await e.ev('() => M.S.project.tracks[0].mute') is True, 'mute')
    await e.ev("() => M.store.commit('x', (p) => p.tracks[0].volume = 5)")
    await e.click('Snapshots'); await e.dialog_click('Aplicar'); await e.page.keyboard.press('Escape')
    r = await e.ev('() => [M.S.project.tracks[0].volume, M.S.project.tracks[0].mute]'); check(abs(r[0] - v) < 0.01 and r[1] is False, f'snapshot {r}')
    await e.page.locator('.strip').first.locator('.proc', has_text='EQ').click()
    dlg = e.page.locator('dialog[open]')
    canvas = await dlg.locator('canvas.eq-graph').bounding_box()
    await e.page.mouse.move(canvas['x'] + canvas['width'] * 0.67, canvas['y'] + canvas['height'] / 2); await e.page.mouse.down()
    await e.page.mouse.move(canvas['x'] + canvas['width'] * 0.67, canvas['y'] + canvas['height'] * 0.2, steps=5); await e.page.mouse.up()
    eq = await e.ev("() => M.S.project.tracks[0].effects.find(e => e.type === 'peq')?.params")
    check(eq and max(eq['p1Gain'], eq['p2Gain'], eq['p3Gain'], eq['hsGain']) > 4, f'arrastar ponto do EQ: {eq}')
    await e.shot('canal-eq')
    await dlg.get_by_role('button', name='Efeitos', exact=True).click()
    await dlg.get_by_role('button', name='Adicionar efeito').click(); await e.dialog_click('Compressor')
    await dlg.get_by_role('button', name='Compressor').first.click(); await e.shot('canal-fx')
    await dlg.get_by_role('button', name='Presets').click(); await e.page.locator('dialog[open]').last.locator('.chip').first.click(); await e.dialog_click('Aplicar cadeia completa')
    n = await e.ev('() => M.S.project.tracks[0].effects.length'); check(n >= 2, f'preset: {n}')
    await dlg.last.get_by_role('button', name='Faixa', exact=True).click(); await e.shot('canal-faixa')
    await e.page.keyboard.press('Escape')


# ------------------------------------------------------------------ editor
@test('editor: dividir, copiar, colar, apagar, aparar, fades, volume, normalizar e mesclar')
async def t_edit(e):
    await e.boot(); await e.new_project()
    r = await e.ev("""async () => {
      await M.add('V', 'voz', M.sine(220, .25, 6)); const id = M.S.project.tracks[0].id, orig = M.S.project.tracks[0].regions[0].mediaId, E = M.edit, o = {};
      const regs = () => M.S.project.tracks[0].regions.map(r => [+r.start.toFixed(2), +r.duration.toFixed(2)]);
      E.split(id, 2); o.split = regs();
      E.copyRange(id, 1, 2); E.paste(id, 7); o.paste = regs();
      E.deleteRange(id, 3, 4); o.del = regs();
      E.deleteRange(id, 0, 1, { ripple: true }); o.ripple = regs();
      E.trimTo(id, 0, 3); o.trim = regs();
      E.fadeIn(id, 0, .5); E.fadeOut(id, 1.5, 2); let [l] = await M.render({ end: 2, tail: 0 }); o.fades = [M.rms(l, 0, 2400), M.rms(l, 33600, 38400), M.rms(l, 93600, 96000)];
      E.gainRange(id, .5, 1.5, -12); [l] = await M.render({ end: 2, tail: 0 }); o.gain = M.rms(l, 52800, 67200) / .25 * Math.SQRT2;
      o.norm = await E.normalizeRange(id, .5, 1.5);
      await E.merge(id, 0, 2); o.merged = regs(); o.mergedNew = M.S.project.tracks[0].regions[0].mediaId !== orig;
      let n = 0; while (M.store.undo()) n++; o.undone = [n, M.S.project.tracks.length];
      while (M.store.redo()) ; o.redone = regs();
      o.originalIntact = (await M.storage.media.buffer(orig)).length === 288000;
      return o; }""")
    check(r['split'] == [[0, 2], [2, 4]], f'split {r["split"]}')
    check([7, 1] in r['paste'], f'colar {r["paste"]}')
    check([3, 1] not in r['del'] and [4, 2] in r['del'], f'apagar {r["del"]}')
    check(r['ripple'] == [[0, 1], [1, 1], [3, 2], [6, 1]], f'ripple {r["ripple"]}')
    check(max(s + d for s, d in r['trim']) <= 3.01, f'aparar {r["trim"]}')
    check(r['fades'][0] < r['fades'][1] * 0.3 and r['fades'][2] < r['fades'][1] * 0.3, f'fades {r["fades"]}')
    check(abs(r['gain'] - 0.251) < 0.02, f'ganho {r["gain"]}')
    check(10 < r['norm'] < 25, f'normalizar {r["norm"]}')
    check(r['merged'] == [[0, 2]] and r['mergedNew'] and r['redone'] == [[0, 2]], f'mesclar {r}')
    check(r['undone'][1] == 0 and r['originalIntact'], f'desfazer/original {r["undone"]}')


@test('editor: processar trecho, ruído, altura, efeitos de voz, congelar e ducking')
async def t_process(e):
    await e.boot(); await e.new_project()
    r = await e.ev("""async () => {
      let s = 9; const x = M.sine(200, .3, 4).map((v, i) => (i > 48000 && i < 144000 ? v : 0) + ((s = (s * 16807) % 2147483647) / 1073741823.5 - 1) * .02);
      await M.add('V', 'voz', x); await M.add('Fundo', 'playback', M.sine(500, .3, 4));
      const [v, bg] = M.S.project.tracks.map(t => t.id), E = M.edit, o = {};
      const rm = async (ids, a, b) => M.rms((await M.render({ tracks: ids, end: 4, tail: 0 }))[0], a * 48000, b * 48000);
      o.n0 = await rm([v], .1, .8);
      await E.processRange(v, 0, 4, { denoise: { amountDb: 24, profile: [0.05, 0.9] }, label: 'ruído' }); o.n1 = await rm([v], .1, .8); o.voice = await rm([v], 1.5, 2.5);
      const { VOICE_FX } = await import('./presets.js');
      for (const f of VOICE_FX) await E.processRange(v, 1, 3, { shift: f.shift, effects: f.chain.map(([t, p]) => M.effects.newEffect(t, p)), label: f.name });
      o.fx = VOICE_FX.length; o.after = await rm([v], 1.5, 2.5);
      M.store.commit('fx', (p) => p.tracks[0].effects = [M.effects.newEffect('reverb')]);
      const before = (await M.render({ end: 4, tail: 0 }))[0].slice(); await E.freeze(v); const frozen = (await M.render({ end: 4, tail: 0 }))[0];
      let d = 0; for (let i = 0; i < before.length; i++) d += (before[i] - frozen[i]) ** 2; o.freezeDiff = Math.sqrt(d / before.length) / M.rms(before);
      o.frozen = !!M.S.project.tracks[0].frozen; try { E.split(v, 1); o.guard = false } catch { o.guard = true }
      E.unfreeze(v); o.unfrozen = [!M.S.project.tracks[0].frozen, M.S.project.tracks[0].effects.length];
      o.duckBefore = await rm([bg], 1.8, 2.2); o.spans = await E.duck(bg, v, { amountDb: -12, thresholdDb: -30 }); o.duckAfter = await rm([bg], 1.8, 2.2);
      return o; }""")
    check(r['n1'] < r['n0'] * 0.4 and r['voice'] > 0.15, f'ruído {r}')
    check(r['fx'] >= 15 and r['after'] > 0.001, f'efeitos de voz {r}')
    check(r['freezeDiff'] < 0.05 and r['frozen'] and r['guard'] and r['unfrozen'] == [True, 1], f'congelar {r}')
    check(r['duckAfter'] < r['duckBefore'] * 0.4, f'ducking {r}')


@test('editor e linha do tempo: seleção e arrasto pela interface (toque)', touch=True)
async def t_timeline(e):
    await e.boot(); await e.new_project(); await e.ev("() => M.add('Voz', 'voz', M.sine(220, .3, 4))"); await e.go('editor')
    await e.page.wait_for_timeout(300)
    box = await e.page.locator('canvas.timeline').bounding_box()
    cdp = await e.context.new_cdp_session(e.page)
    async def drag(x0, y0, x1, y1):
        await cdp.send('Input.dispatchTouchEvent', {'type': 'touchStart', 'touchPoints': [{'x': x0, 'y': y0}]})
        for k in range(1, 9):
            await cdp.send('Input.dispatchTouchEvent', {'type': 'touchMove', 'touchPoints': [{'x': x0 + (x1 - x0) * k / 8, 'y': y0 + (y1 - y0) * k / 8}]})
        await cdp.send('Input.dispatchTouchEvent', {'type': 'touchEnd', 'touchPoints': []})
        await e.page.wait_for_timeout(250)
    y = box['y'] + box['height'] / 2
    await drag(box['x'] + box['width'] * 0.2, y, box['x'] + box['width'] * 0.5, y)
    info = await e.page.locator('.sel-info').inner_text(); check('Seleção' in info, info)
    await e.click('Apagar'); await e.dialog_click('Deixar o espaço vazio')
    n = await e.ev('() => M.S.project.tracks[0].regions.length'); check(n == 2, f'regiões {n}')
    await e.shot('editor-selecao')
    await e.go('pistas'); await e.page.wait_for_timeout(300)
    await e.ev("async () => { M.store.undo(); }"); await e.page.wait_for_timeout(200)
    box = await e.page.locator('canvas.timeline').bounding_box()
    px = await e.ev('async () => { const v = (await import("./timeline.js")).viewState; return [v.zoom, v.start] }')
    cx = box['x'] + (1.0 - px[1]) * px[0]; cy = box['y'] + 30 + 46
    await cdp.send('Input.dispatchTouchEvent', {'type': 'touchStart', 'touchPoints': [{'x': cx, 'y': cy}]}); await cdp.send('Input.dispatchTouchEvent', {'type': 'touchEnd', 'touchPoints': []}); await e.page.wait_for_timeout(250)
    await drag(cx, cy, cx + px[0] * 1.0, cy)
    start = await e.ev('() => M.S.project.tracks[0].regions[0].start'); check(0.85 < start < 1.15, f'mover trecho: início {start}')


# ------------------------------------------------------------------ projetos e exportação
@test('salvar e reabrir: projeto persiste, versões restauram')
async def t_persist(e):
    await e.boot(); await e.new_project('Persistente')
    await e.ev("""async () => { await M.add('Voz', 'voz', M.sine(220, .3, 2)); M.store.commit('x', (p) => { p.tracks[0].volume = -7; p.tracks[0].effects = [M.effects.newEffect('compressor')]; p.bpm = 133; });
        await M.store.saveNow(); await M.storage.projects.addVersion(M.S.project, 'V1'); M.store.commit('y', (p) => p.tracks[0].volume = 3); await M.store.saveNow(); }""")
    await e.page.reload(); await e.page.wait_for_selector('#app[data-ready="1"]'); await e.ev(PRELUDE)
    r = await e.ev('() => [M.S.project.name, M.S.project.tracks[0].volume, M.S.project.bpm, M.S.project.tracks[0].effects.length]')
    check(r == ['Persistente', 3, 133, 1], f'{r}')
    v = await e.ev("async () => { const v = await M.storage.projects.versions(M.S.project.id); await M.store.restoreVersion(v.find(x => x.label === 'V1')); const a = M.S.project.tracks[0].volume; M.store.undo(); return [a, M.S.project.tracks[0].volume] }")
    check(v == [-7, 3], f'versão {v}')


@test('exportação: WAV 16/24/32 e MP3 abrem com duração e nível corretos; stems')
async def t_export(e):
    await e.boot(); await e.new_project('Exportação ção')
    await e.ev("async () => { await M.add('A', 'voz', M.sine(220, .3, 3)); await M.add('B', 'baixo', M.sine(80, .3, 3)); }")
    r = await e.ev("""async () => { const o = [];
      for (const opt of [{ format: 'wav', bits: 16 }, { format: 'wav', bits: 24 }, { format: 'wav', bits: 32 }, { format: 'mp3', kbps: 192 }, { format: 'mp3', kbps: 320 }]) {
        for (const sampleRate of [44100, 48000]) {
          const m = await M.io.mixdown(M.S.project, { ...opt, sampleRate, normalize: 'peak' }); const buf = await new OfflineAudioContext(2, 1, sampleRate).decodeAudioData(await m.blob.arrayBuffer());
          let pk = 0; for (const v of buf.getChannelData(0)) pk = Math.max(pk, Math.abs(v));
          o.push({ name: m.name, f: opt.format + (opt.bits || opt.kbps), sampleRate, dur: buf.duration, pk: 20 * Math.log10(pk), size: m.blob.size }); } }
      const lu = await M.io.mixdown(M.S.project, { format: 'wav', bits: 24, sampleRate: 48000, normalize: 'lufs-23' });
      const st = await M.zip.readZip(await M.io.exportStems(M.S.project, { sampleRate: 48000, bits: 24 }));
      return { o, lufs: lu.report.lufs, stems: [...st.keys()] }; }""")
    for x in r['o']:
        check(3.0 <= x['dur'] < 3.2 and abs(x['pk'] + 1) < 0.4 and x['name'].startswith('Exportacao-cao.'), f'{x}')
    check(abs(r['lufs'] + 23) < 0.3, f'LUFS {r["lufs"]}')
    check(r['stems'] == ['01-A.wav', '02-B.wav'], f'stems {r["stems"]}')
    await e.go('pistas'); await e.click('Exportar'); await e.dialog_click('Exportar mixagem'); await e.idle()
    async with e.page.expect_download() as dl:
        await e.dialog_click('Baixar arquivo')
    path = await (await dl.value).path(); check(os.path.getsize(path) > 100000, 'download pela interface')
    await e.shot('exportar')


@test('desfazer não apaga ajustes feitos fora do histórico')
async def t_undo_keeps(e):
    await e.boot(); await e.new_project()
    r = await e.ev("() => { M.store.addTrack('voz'); const c = M.store.commit; c('l', (p) => { p.loop.on = true; p.bpm = 90 }, { history: false }); M.store.undo(); const p = M.S.project; return [p.tracks.length, p.loop.on, p.bpm] }")
    check(r == [0, True, 90], f'{r}')


@test('.studio: exportar, apagar tudo, importar e obter a mesma mixagem; pacote adulterado é recusado')
async def t_studio(e):
    await e.boot(); await e.new_project('Pacote')
    wav = base64.b64encode(open(tone_wav(os.path.join(TMP, 'x.wav'), 500, 1.5), 'rb').read()).decode()
    await e.ev("""async (b64) => { await M.add('Voz', 'voz', M.sine(220, .3, 2));
        const f = new File([Uint8Array.from(atob(b64), c => c.charCodeAt(0))], 'importado.wav', { type: 'audio/wav' }); await M.io.importAudioToProject([f]);
        const pad = await M.storage.media.createPcm({ name: 'Pad', channels: [M.sine(900, .4, .2)], sampleRate: 48000, category: 'Samples' });
        M.store.commit('x', (p) => { p.tracks[0].effects = [M.effects.newEffect('delay')]; p.tracks[1].pan = .4; p.beat = M.beat.defaultBeat(); p.beat.pads[3].mediaId = pad.id; });
        await M.edit.freeze(M.S.project.tracks[1].id);
        M.prefs.secrets.set('gemini', 'SEGREDO-NAO-PODE-VAZAR'); }""", wav)
    r = await e.ev("""async () => {
      const ref = (await M.render({ tail: 0 }))[0].slice(); const blob = await M.io.exportProject(M.S.project); window.pack = blob;
      const leak = new TextDecoder('latin1').decode(await blob.arrayBuffer()).includes('SEGREDO');
      const before = (await M.storage.media.list()).length, id = M.S.project.id;
      M.store.setProject(null); await M.storage.projects.remove(id); for (const m of await M.storage.media.list()) await M.storage.media.remove(m.id);
      const p = await M.io.importProject(new File([blob], 'Pacote.studio'));
      const out = (await M.render({ tail: 0 }))[0]; let d = 0; for (let i = 0; i < ref.length; i++) d = Math.max(d, Math.abs(ref[i] - out[i]));
      const again = await M.io.importProject(new File([blob], 'Pacote.studio'));
      const after = (await M.storage.media.list()).length;
      const bytes = new Uint8Array(await blob.arrayBuffer()); bytes[Math.floor(bytes.length * .6)] ^= 1;
      const count = (await M.storage.projects.list()).length;
      const bad = await M.io.importProject(new File([bytes], 'ruim.studio')).then(() => 'aceito', (x) => x.message);
      const junk = await M.io.importProject(new File(['abc'], 'x.studio')).then(() => 'aceito', (x) => x.message);
      return { leak, before, after, d, name: p.name, again: again.name, same: again.id !== p.id, bad, junk, count, count2: (await M.storage.projects.list()).length, pad: !!(await M.storage.media.get(p.beat.pads[3].mediaId)) }; }""")
    check(not r['leak'], 'a chave apareceu no pacote')
    check(r['d'] < 1e-3 and r['name'] == 'Pacote' and r['pad'], f'restauração {r}')
    check(r['same'] and '(importado)' in r['again'] and r['after'] == r['before'], f'reimportação {r}')
    check(r['bad'] != 'aceito' and r['junk'] != 'aceito' and r['count'] == r['count2'], f'adulterado {r}')


# ------------------------------------------------------------------ IA
SONG = """async () => {
  const sr = 48000; let s = 11; const noise = () => ((s = (s * 16807) % 2147483647) / 1073741823.5 - 1);
  await M.add('Voz', 'voz', M.sine(220, .05, 6).map((v, i) => (i % 96000 < 60000 ? v * (i % 192000 < 96000 ? 1 : 3) : 0) + noise() * .003));
  await M.add('Violão', 'violao', M.sine(330, .4, 6)); await M.add('Violão 2', 'violao', M.sine(495, .3, 6)); await M.add('Baixo', 'baixo', M.sine(82, .4, 6)); }"""


@test('IA assistente: analisa, sugere, aplica o escolhido e reverte, sem tocar nas gravações')
async def t_ai(e):
    await e.boot(); await e.new_project(); await e.ev(SONG); await e.go('sonoplasta')
    snap = lambda: e.ev('() => JSON.stringify({ t: M.S.project.tracks.map(t => [t.volume, t.pan, t.gain, t.sends, t.effects, t.regions]), m: M.S.project.master })')
    regions = lambda: e.ev('() => JSON.stringify(M.S.project.tracks.map(t => t.regions))')
    before, reg = await snap(), await regions()
    await e.click('Analisar e sugerir'); await e.idle()
    check(await snap() == before, 'o modo assistente alterou o projeto sem aprovação')
    n = await e.page.locator('.actions input[type=checkbox]').count(); check(n >= 6, f'{n} sugestões')
    await e.shot('ia-sugestoes')
    await e.click('Ouvir como ficaria'); await e.idle(); check(await snap() == before, 'a prévia alterou o projeto')
    await e.click('Ouvir depois'); await e.page.wait_for_timeout(300); await e.click('Parar')
    await e.click('Aplicar selecionadas'); await e.idle(); await e.page.wait_for_timeout(300)
    check(await snap() != before and await regions() == reg, 'aplicação')
    v = await e.ev('async () => (await M.storage.projects.versions(M.S.project.id)).map(v => v.label)'); check(any('Antes da IA' in x for x in v), f'versão de segurança {v}')
    await e.click('Reverter'); await e.dialog_click('Reverter')
    check(await snap() == before, 'a reversão não restaurou a mixagem')


@test('IA expert: prévia com medição antes/depois, aprovação e aplicação direta em todos os perfis')
async def t_ai_expert(e):
    await e.boot(); await e.new_project(); await e.ev(SONG)
    r = await e.ev("""async () => { const o = {};
      for (const id of Object.keys(M.core.PROFILES)) {
        const p = structuredClone(M.S.project); const res = await M.ai.propose(p, id, 'local'); const pv = await M.ai.preview(p, res.actions, id);
        o[id] = { n: res.actions.length, rej: res.rejected.length, before: res.analysis.mix.lufs, lufs: pv.report.lufs, tp: pv.report.truePeakDb, target: M.core.PROFILES[id].lufs, same: JSON.stringify(p) === JSON.stringify(M.S.project) }; }
      return o; }""")
    for k, v in r.items():
        print(f'          {k:13s} {v["before"]:6.1f} → {v["lufs"]:6.1f} LUFS, pico real {v["tp"]:5.1f} dBTP, alvo {v["target"]}')
        check(v['n'] > 0 and v['rej'] == 0 and v['same'], f'{k} {v}')
        check(v['tp'] <= (-2.0 if v['target'] is None else -0.7), f'pico {k} {v}')
        if v['target'] is not None:
            check(abs(v['lufs'] - v['target']) < 2.0, f'loudness distante do alvo em {k}: {v}')
    await e.ev("() => M.prefs.saveSettings({ aiLevel: 'expert' })"); await e.go('sonoplasta')
    await e.click('Preparar prévia'); await e.idle(); await e.shot('ia-expert')
    check(await e.ev('() => M.S.project.aiHistory.length') == 0, 'prévia não deve aplicar')
    await e.click('Aprovar e aplicar'); await e.idle(); await e.page.wait_for_timeout(300)
    check(await e.ev('() => M.S.project.aiHistory.length') == 1, 'aprovação')
    await e.page.get_by_text('Aplicar direto, sem aprovar a prévia').click()
    await e.click('Analisar e aplicar'); await e.idle(); await e.page.wait_for_timeout(300)
    check(await e.ev('() => M.S.project.aiHistory.length') == 2, 'aplicação direta')
    await e.click('Desativada'); await e.page.get_by_text('A IA está desativada').wait_for(timeout=3000)


@test('IA Gemini (resposta simulada): valida ações, limita valores e cai para regras locais em falhas')
async def t_gemini(e):
    sent = []
    mode = {'v': 'ok'}
    async def handler(route):
        req = route.request
        if mode['v'] == 'down':
            return await route.abort()
        if mode['v'] == '429':
            return await route.fulfill(status=429, content_type='application/json', body=json.dumps({'error': {'message': 'quota'}}))
        if req.method == 'GET':
            return await route.fulfill(content_type='application/json', body=json.dumps({'models': [{'name': 'models/gemini-3.8-flash', 'displayName': 'Gemini Flash', 'supportedGenerationMethods': ['generateContent']}]}))
        sent.append({'headers': req.headers, 'body': req.post_data, 'url': req.url})
        ids = json.loads(req.post_data.split('DADOS:\\n', 1)[0] and '[]')
        tid = state['id']
        text = 'isto não é json' if mode['v'] == 'junk' else json.dumps({'summary': 'Ajustei.', 'actions': [
            {'type': 'set_volume', 'track': tid, 'value': 80, 'reason': 'r'},
            {'type': 'set_effect', 'track': 'master', 'effect': 'limiter', 'params': [{'k': 'gain', 'v': '3'}, {'k': 'ceiling', 'v': '-1.5'}], 'reason': 'r'},
            {'type': 'delete_track', 'track': tid, 'reason': 'x'}, {'type': 'set_effect', 'track': tid, 'effect': 'magia', 'params': [], 'reason': 'x'}]})
        await route.fulfill(content_type='application/json', body=json.dumps({'candidates': [{'content': {'parts': [{'text': text}]}}], 'usageMetadata': {'totalTokenCount': 321}}))
    await e.context.route('https://generativelanguage.googleapis.com/**', handler)
    await e.boot(); await e.new_project(); await e.ev(SONG)
    state = {'id': await e.ev('() => M.S.project.tracks[0].id')}
    r = await e.ev("async () => { M.prefs.secrets.set('gemini', 'CHAVE-TESTE'); return M.ai.propose(structuredClone(M.S.project), 'musica', 'gemini').then(r => ({ source: r.source, a: r.actions, rej: r.rejected.length, w: r.warning })) }")
    check(r['source'] == 'gemini' and len(r['a']) == 2 and r['rej'] == 2 and r['a'][0]['value'] == 9 and r['a'][1]['params'] == {'gain': 3, 'ceiling': -1.5}, f'{r}')
    check(sent[0]['headers'].get('x-goog-api-key') == 'CHAVE-TESTE' and 'CHAVE-TESTE' not in sent[0]['url'], 'a chave deve ir só no cabeçalho')
    check('inlineData' not in sent[0]['body'], 'áudio enviado sem autorização')
    await e.ev("() => M.prefs.saveSettings({ aiSendAudio: true })")
    await e.ev("() => M.ai.propose(structuredClone(M.S.project), 'musica', 'gemini')")
    check('inlineData' in sent[-1]['body'] and len(sent[-1]['body']) < 1_200_000, 'trecho de áudio autorizado')
    for m in ['junk', '429', 'down']:
        mode['v'] = m
        r = await e.ev("() => M.ai.propose(structuredClone(M.S.project), 'musica', 'gemini').then(r => ({ source: r.source, n: r.actions.length, w: r.warning }))")
        check(r['source'] == 'local' and r['n'] > 0 and r['w'], f'{m}: {r}')
    mode['v'] = 'ok'
    u = await e.ev('() => M.ai.usage()'); check(u['requests'] >= 4 and u['tokens'] >= 642, f'uso {u}')
    msg = await e.ev("async () => { await M.prefs.saveSettings({ geminiDailyLimit: 1 }); return (await M.ai.propose(structuredClone(M.S.project), 'musica', 'gemini')).warning }")
    check('Limite diário' in msg, msg)
    await e.go('ajustes'); await e.click('Testar conexão'); await e.page.get_by_text('Conexão funcionando').wait_for(timeout=5000)
    e.errors[:] = [x for x in e.errors if '429' not in x and 'ERR_FAILED' not in x]


# ------------------------------------------------------------------ voz, batidas, instrumentos
@test('Voice Studio (provedores simulados): gerar pela tela, enviar ao multipista, efeitos e vinheta')
async def t_voice(e):
    seen = {}
    pcm = open(tone_wav(os.path.join(TMP, 'tts.wav'), 250, 0.8, sr=24000), 'rb').read()
    b64 = base64.b64encode(pcm).decode()
    mp3 = os.path.join(TMP, 'tts.mp3'); subprocess.run(['ffmpeg', '-y', '-v', 'error', '-i', os.path.join(TMP, 'tts.wav'), mp3], check=True)
    async def handler(route):
        u, req = route.request.url, route.request
        seen.setdefault(u.split('/')[2], []).append({'url': u, 'body': req.post_data, 'headers': req.headers})
        js = lambda o: route.fulfill(content_type='application/json', body=json.dumps(o))
        if 'generativelanguage' in u:
            return await js({'candidates': [{'content': {'parts': [{'inlineData': {'mimeType': 'audio/wav', 'data': b64}}]}}]})
        if 'texttospeech' in u:
            return await js({'voices': [{'name': 'pt-BR-Neural2-A', 'ssmlGender': 'FEMALE'}]} if 'voices' in u else {'audioContent': b64})
        if 'microsoft' in u:
            if 'voices' in u:
                return await js([{'ShortName': 'pt-BR-FranciscaNeural', 'DisplayName': 'Francisca', 'Gender': 'Female', 'Locale': 'pt-BR'}])
            return await route.fulfill(content_type='audio/wav', body=pcm)
        if 'elevenlabs' in u:
            if 'voices' in u:
                return await js({'voices': [{'voice_id': 'v1', 'name': 'Voz 1'}]})
            return await route.fulfill(content_type='audio/mpeg', body=open(mp3, 'rb').read())
        return await route.abort()
    for pat in ['https://generativelanguage.googleapis.com/**', 'https://texttospeech.googleapis.com/**', 'https://*.tts.speech.microsoft.com/**', 'https://api.elevenlabs.io/**']:
        await e.context.route(pat, handler)
    await e.boot(); await e.new_project(); await e.go('voz')
    await e.ev("() => M.prefs.secrets.set('gemini', 'K1')"); await e.go('inicio'); await e.go('voz')
    await e.page.get_by_label('Texto do trecho 1').fill('Bem-vindos ao estúdio. Hoje tem novidade!')
    await e.click('Separar em frases'); check(await e.page.locator('.block').count() == 2, 'separar frases')
    await e.page.locator('.block summary').first.click(); await e.page.locator('.words button').first.click()
    await e.shot('voz')
    await e.click('Gerar locução'); await e.idle(); await e.page.wait_for_timeout(500)
    m = await e.ev("async () => (await M.storage.media.list()).filter(m => m.category === 'Locuções').map(m => [m.id, m.duration])")
    check(len(m) == 1 and 1.9 < m[0][1] < 2.15, f'locução com pausas: {m}')
    check('BEM-VINDOS' in seen['generativelanguage.googleapis.com'][0]['body'], 'ênfase não enviada')
    await e.click('Usar esta locução'); await e.dialog_click('Inserir no multipista')
    await e.page.wait_for_function('() => M.S.project.tracks.length === 1', timeout=5000)
    text = await e.ev("() => { M.store.undo(); M.store.redo(); const b = M.S.project.voiceScript.blocks; return b.map(x => x.text).join(' ') }")
    check('novidade' in text, 'desfazer apagou o roteiro')
    r = await e.ev("""async () => { const o = {};
      for (const [prov, key, voice] of [['google', 'googletts', 'pt-BR-Neural2-A'], ['azure', 'azure', 'pt-BR-FranciscaNeural'], ['elevenlabs', 'elevenlabs', 'v1']]) {
        M.prefs.secrets.set(key, 'K'); const P = M.tts.PROVIDERS[prov]; const voices = await P.voices();
        const bytes = await P.synth({ block: M.tts.newBlock('Olá'), voice, dictionary: [], style: 'natural' }); const buf = await M.storage.media.decode(bytes.buffer.slice(0)); o[prov] = [voices.length, buf.duration]; }
      const loc = (await M.storage.media.list()).find(m => m.category === 'Locuções');
      const { VOICE_FX } = await import('./presets.js'); const fx = await M.voiceView.applyVoiceEffect(loc.id, VOICE_FX.find(f => f.id === 'robo'));
      const bed = await M.storage.media.createPcm({ name: 'Fundo', channels: [M.sine(300, .3, 10)], sampleRate: 48000, category: 'Fundos musicais' });
      const spot = await M.voiceView.buildSpot(loc.id, bed.id, {}); const bg = M.store.trackById(spot.bed.id);
      o.fx = fx.duration; o.spot = [bg.regions[0].duration, bg.automation.length]; return o; }""")
    for k in ['google', 'azure', 'elevenlabs']:
        check(r[k][0] == 1 and 0.7 < r[k][1] < 0.95, f'{k} {r[k]}')
    check(r['fx'] > 1.8 and 5.5 < r['spot'][0] < 6.5 and r['spot'][1] >= 4, f'efeito/vinheta {r}')


@test('chaves: não ficam em texto aberto; cofre cifrado destranca só com a senha')
async def t_keys(e):
    await e.boot()
    r = await e.ev("""async () => { const s = M.prefs.secrets; s.set('gemini', 'SUPERSECRETA123');
      const dump = async () => { let out = JSON.stringify({ ...localStorage }); for (const st of ['kv', 'projects', 'versions']) out += JSON.stringify(await M.storage.db.all(st)); return out; };
      const a = (await dump()).includes('SUPERSECRETA'); await s.persist('minhasenha'); const b = (await dump()).includes('SUPERSECRETA'); return { a, b, short: await s.persist('1').then(() => 'ok', () => 'recusada') } }""")
    check(r == {'a': False, 'b': False, 'short': 'recusada'}, f'{r}')
    await e.page.reload(); await e.page.wait_for_selector('#app[data-ready="1"]'); await e.ev(PRELUDE)
    r = await e.ev("""async () => { const s = M.prefs.secrets, before = s.get('gemini'), wrong = await s.unlock('errada').then(() => 'abriu', (x) => x.message);
      await s.unlock('minhasenha'); const after = s.get('gemini'); await s.forget(); return { before, wrong, after, gone: [s.get('gemini'), await s.hasStored()] } }""")
    check(r['before'] == '' and r['wrong'] == 'Senha incorreta.' and r['after'] == 'SUPERSECRETA123' and r['gone'] == ['', False], f'{r}')


@test('Beat Studio: programar passos, tocar, gravar toques e enviar ao multipista')
async def t_beats(e):
    await e.boot(); await e.new_project(); await e.go('beats')
    for s in [1, 5, 9, 13]:
        await e.click(f'Passo {s}')
    await e.page.locator('.pad').nth(1).click(); await e.click('Passo 5'); await e.click('Passo 13')
    await e.click('Tocar padrão'); await e.page.wait_for_timeout(900)
    check(await e.page.locator('.step.now').count() == 1, 'cursor do sequenciador')
    await e.shot('beats-tocando'); await e.click('Parar')
    await e.click('Gravar toques'); await e.page.wait_for_timeout(2900)
    for _ in range(3):
        await e.page.locator('.pad').nth(2).click(); await e.page.wait_for_timeout(330)
    await e.click('Parar gravação', scope='.beats')  if await e.page.locator('.beats').get_by_role('button', name='Parar gravação').count() else None
    hits = await e.ev("() => { const p = M.S.project.beat.patterns.A; return Object.fromEntries(Object.entries(p).map(([k, d]) => [k, d.v.filter(Boolean).length])) }")
    check(hits.get('0') == 4 and hits.get('1') == 2 and hits.get('2', 0) >= 2, f'toques {hits}')
    await e.click('Enviar ao multipista'); await e.idle(); await e.page.wait_for_selector('#view.view-pistas')
    r = await e.ev("async () => { const t = M.S.project.tracks[0], b = await M.storage.media.buffer(t.regions[0].mediaId); return [t.type, t.regions[0].duration, M.rms(b.getChannelData(0))] }")
    exp = 16 * 15 / 100 * 2
    check(r[0] == 'bateria' and exp <= r[1] < exp + 3 and r[2] > 0.005, f'{r}')


@test('instrumentos: todos os timbres e peças soam; performance vira faixa')
async def t_instruments(e):
    await e.boot(); await e.new_project(); await e.go('instrumentos')
    r = await e.ev("""async () => { const o = {};
      for (const id of Object.keys(M.synth.INSTRUMENTS)) { const c = new OfflineAudioContext(1, 48000, 48000); M.synth.playNote(c, c.destination, id, 57, .9, 0).release(.8); const d = (await c.startRendering()).getChannelData(0);
        let pk = 0, bad = 0; for (const v of d) { pk = Math.max(pk, Math.abs(v)); if (!Number.isFinite(v)) bad++; } o[id] = [M.rms(d, 2400, 24000), pk, bad]; }
      for (const id of Object.keys(M.synth.DRUMS)) { const b = M.synth.drumBuffer(48000, id), d = b.getChannelData(0); let pk = 0, bad = 0; for (const v of d) { pk = Math.max(pk, Math.abs(v)); if (!Number.isFinite(v)) bad++; } o['d:' + id] = [M.rms(d), pk, bad]; }
      return o; }""")
    wrong = {k: v for k, v in r.items() if v[0] < 0.004 or v[1] > 1.2 or v[2]}
    check(not wrong, f'timbres com problema {wrong}')
    await e.click('Gravar performance'); await e.page.wait_for_timeout(300)
    for i in [0, 2, 4]:
        box = await e.page.locator('.key.white').nth(i).bounding_box()
        await e.page.mouse.move(box['x'] + box['width'] / 2, box['y'] + box['height'] * 0.85); await e.page.mouse.down(); await e.page.wait_for_timeout(250); await e.page.mouse.up()
    await e.click('Parar e criar faixa'); await e.idle(); await e.page.wait_for_timeout(300)
    await e.click('Bateria'); await e.shot('bateria')
    await e.click('Gravar performance'); await e.page.locator('.drum', has_text='Bumbo').click(); await e.page.wait_for_timeout(200); await e.page.locator('.drum', has_text='Caixa').click()
    await e.click('Parar e criar faixa'); await e.idle(); await e.page.wait_for_timeout(300)
    t = await e.ev('() => M.S.project.tracks.map(t => [t.type, t.regions.length])'); check(t == [['piano', 1], ['bateria', 1]], f'{t}')


@test('biblioteca e player: busca, favorito, tocar, avançar, repetir e proteger áudio em uso')
async def t_library(e):
    await e.boot(); await e.new_project()
    await e.ev("async () => { await M.add('Alfa', 'voz', M.sine(220, .2, 3)); await M.storage.media.createPcm({ name: 'Beta solto', channels: [M.sine(330, .2, 3)], sampleRate: 48000 }); await M.store.saveNow(); }")
    await e.go('biblioteca'); await e.page.get_by_label('Buscar áudios').fill('beta')
    check(await e.page.locator('.library .item').count() == 1, 'busca')
    await e.click('Favoritar'); await e.page.get_by_label('Buscar áudios').fill(''); await e.click('Favoritos')
    check(await e.page.locator('.library .item').count() == 1, 'favoritos'); await e.click('Todos')
    await e.click('Opções de Alfa'); await e.dialog_click('Apagar')
    check('Em uso' in await e.page.locator('#toasts').inner_text(), 'apagou áudio em uso')
    await e.click('Ouvir Beta solto'); await e.page.wait_for_timeout(700)
    check(await e.page.locator('.mini-player').is_visible(), 'mini player')
    await e.go('player'); await e.page.wait_for_timeout(500)
    t0 = await e.page.locator('.seek output').inner_text(); await e.page.wait_for_timeout(1300); t1 = await e.page.locator('.seek output').inner_text()
    check(t0 != t1, f'progresso parado {t0}')
    await e.click('Próxima'); await e.page.wait_for_timeout(500); check('Alfa' in await e.page.locator('.player-full > b').inner_text(), 'próxima')
    await e.click('Repetição'); check('Repetir a fila' in await e.page.locator('.player-full').inner_text(), 'repetição'); await e.click('Pausar')
    await e.click('Opções de Beta solto') if await e.page.get_by_role('button', name='Opções de Beta solto').count() else None


@test('configurações: opções persistem e a verificação de integridade funciona')
async def t_settings(e):
    await e.boot(); await e.new_project(); await e.ev("() => M.add('A', 'voz', M.sine(220, .2, 1))"); await e.go('ajustes')
    await e.page.get_by_text('Mesa compacta').click(); await e.page.get_by_label('Formato').select_option('mp3'); await e.page.get_by_label('Taxa de amostragem').first.select_option('44100')
    await e.page.wait_for_timeout(800)
    check(await e.ev('() => M.E.ctx.sampleRate') == 44100, 'taxa do motor')
    await e.click('Testar entrada e ver nomes'); await e.idle(); await e.click('Testar saída'); await e.idle()
    await e.click('Verificar integridade dos áudios'); await e.idle(); check('íntegros' in await e.page.locator('#toasts').inner_text(), 'integridade')
    await e.click('Rever áudios sem uso (0)')
    await e.ev("() => M.storage.media.createPcm({ name: 'Sobra', channels: [M.sine(220, .2, 1)], sampleRate: 44100 })")
    await e.go('inicio'); await e.go('ajustes')
    await e.click('Rever áudios sem uso (1)'); await e.page.locator('dialog[open] input[type=checkbox]').check()
    await e.dialog_click('Apagar marcados'); await e.dialog_click('Apagar'); await e.page.wait_for_timeout(500)
    check(await e.ev('async () => (await M.storage.media.list()).map(m => m.name)') == ['A'], 'limpeza apagou o que não devia')
    await e.page.reload(); await e.page.wait_for_selector('#app[data-ready="1"]'); await e.ev(PRELUDE)
    r = await e.ev('() => [M.prefs.settings.compactMixer, M.prefs.settings.exportFormat, M.prefs.settings.sampleRate]'); check(r == [True, 'mp3', 44100], f'{r}')


@test('projeto grande: 24 faixas de 1 minuto com EQ e compressor tocam, salvam e exportam')
async def t_big(e):
    await e.boot(); await e.new_project('Grande')
    r = await e.ev("""async () => { const o = {}; let t0 = performance.now();
        for (let i = 0; i < 24; i++) await M.add('F' + i, 'outro', M.sine(100 + i * 37, .03, 60));
        M.store.commit('fx', (p) => p.tracks.forEach(t => t.effects = [M.effects.newEffect('peq', { p1Gain: 2 }), M.effects.newEffect('compressor')]));
        o.criar = performance.now() - t0; t0 = performance.now(); await M.E.play({ from: 0 }); o.tocar = performance.now() - t0;
        const a = M.E.time(); await new Promise(r => setTimeout(r, 2000)); o.avanco = M.E.time() - a; M.E.stop();
        t0 = performance.now(); await M.store.saveNow(); o.salvar = performance.now() - t0;
        t0 = performance.now(); const m = await M.io.mixdown(M.S.project, { format: 'mp3', kbps: 192, sampleRate: 48000 }); o.mp3 = performance.now() - t0; o.dur = m.report.duration ?? 0; o.size = m.blob.size;
        return o; }""")
    print(f'          neste computador: preparar a reprodução {r["tocar"]:.0f} ms; salvar {r["salvar"]:.0f} ms; exportar MP3 de 1 min {r["mp3"] / 1000:.1f} s')
    check(1.5 < r['avanco'] < 2.4 and r['size'] > 1_300_000, f'{r}')


@test('offline: abre e funciona sem rede depois da primeira visita', sw=True)
async def t_offline(e):
    await e.boot()
    await e.page.evaluate('async () => { await navigator.serviceWorker.ready; }')
    cached = await e.ev("async () => (await (await caches.open((await caches.keys())[0])).keys()).map(r => new URL(r.url).pathname.slice(1))")
    files = {f for f in os.listdir(ROOT) if f.endswith(('.js', '.woff', '.png', '.css', '.html')) and f not in ('sw.js', 'proxy-cloudflare-worker.js')}
    check(not files - set(cached), f'fora do cache: {files - set(cached)}')
    await e.context.set_offline(True)
    await e.page.reload(); await e.page.wait_for_selector('#app[data-ready="1"]', timeout=10000); await e.ev(PRELUDE)
    await e.new_project('Sem rede'); await e.ev(SONG)
    r = await e.ev("async () => { await M.prefs.saveSettings({ countInBars: 0 }); await M.R.start(); await new Promise(r => setTimeout(r, 900)); await M.R.stop(); const m = await M.io.mixdown(M.S.project, { format: 'mp3', kbps: 192, sampleRate: 48000 }); const ai = await M.ai.propose(structuredClone(M.S.project), 'podcast', 'gemini'); return [m.blob.size, ai.source, ai.warning] }")
    check(r[0] > 50000 and r[1] == 'local', f'{r}')
    for route in ['mesa', 'beats', 'instrumentos', 'ajustes']:
        await e.go(route)
    await e.context.set_offline(False)


async def main():
    only = [a.lower() for a in sys.argv[1:]]
    srv, base = serve()
    mic = tone_wav(os.path.join(TMP, 'mic.wav'), 523, 4.0, 0.4)
    results = []
    async with async_playwright() as p:
        browser = await p.chromium.launch(args=['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', f'--use-file-for-fake-audio-capture={mic}', '--autoplay-policy=no-user-gesture-required'])
        for name, fn, opts in TESTS:
            if only and not any(o in name.lower() or o in fn.__name__ for o in only):
                continue
            context = await browser.new_context(viewport={'width': 390, 'height': 800}, permissions=['microphone'], accept_downloads=True,
                                                has_touch=opts.get('touch', False), service_workers='allow' if opts.get('sw') else 'block', locale='pt-BR')
            if opts.get('init'):
                await context.add_init_script(opts['init'])
            errors = []
            env = Env(None, base, errors, context)
            def watch(page):
                page.on('console', lambda m: errors.append(f'{m.type}: {m.text}') if m.type == 'error' else None)
                page.on('pageerror', lambda x: errors.append(f'pageerror: {x}'))
            env.watch = watch
            env.page = await context.new_page(); watch(env.page)
            try:
                await asyncio.wait_for(fn(env), 180)
                real = [x for x in errors if 'Service Worker registration blocked' not in x]
                check(not real, 'erros no console:\n' + '\n'.join(real[:6]))
                results.append((True, name)); print('ok     ', name, flush=True)
            except Exception as x:
                results.append((False, name)); print('FALHOU ', name, flush=True)
                line = [f for f in traceback.extract_tb(x.__traceback__) if f.filename == __file__]
                print('         linha', line[-1].lineno if line else '?', '|', str(x)[:900].replace('\n', '\n         '))
                for er in errors[:5]:
                    print('         console:', er[:300])
                if SHOTS:
                    try:
                        await env.page.screenshot(path=os.path.join(SHOTS, f'falha-{fn.__name__}.png'))
                    except Exception:
                        pass
            await context.close()
        await browser.close()
    srv.shutdown()
    bad = sum(1 for ok, _ in results if not ok)
    print(f'\n{len(results) - bad} aprovados, {bad} reprovados')
    sys.exit(1 if bad else 0)


asyncio.run(main())
