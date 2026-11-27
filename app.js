// Estrutura principal: navegação, transporte, inicialização e recuperação.
import { h, icon, button, toast, fail, sheet, fmtTime, task, confirmDialog, vibrate } from './ui.js';
import { store, on, openProject, commit, undo, redo, saveNow, projectDuration, emit } from './store.js';
import { projects, kv } from './storage.js';
import { engine } from './engine.js';
import { recorder } from './recorder.js';
import { loadSettings, settings } from './prefs.js';
import * as home from './view-home.js';
import * as tracks from './view-tracks.js';
import * as mixer from './view-mixer.js';
import * as editor from './view-editor.js';
import * as aiView from './view-ai.js';
import * as voice from './view-voice.js';
import * as beats from './view-beats.js';
import * as instruments from './view-instruments.js';
import * as library from './view-library.js';
import * as player from './view-player.js';
import * as config from './view-settings.js';

export const VERSION = '1.0.0';
const ROUTES = [
  ['inicio', 'Início', 'home', home.mountHome, false], ['pistas', 'Gravador multipista', 'tracks', tracks.mount, true, 'Pistas'],
  ['mesa', 'Mesa digital', 'mixer', mixer.mount, true, 'Mesa'], ['editor', 'Editor de áudio', 'editor', editor.mount, true, 'Editor'],
  ['sonoplasta', 'IA Sonoplasta', 'ai', aiView.mount, true], ['voz', 'Voice Studio', 'voice', voice.mount, true],
  ['beats', 'Beat Studio', 'beat', beats.mount, true], ['instrumentos', 'Instrumentos virtuais', 'piano', instruments.mount, true],
  ['biblioteca', 'Biblioteca de áudio', 'library', library.mount, false], ['player', 'Player de músicas', 'player', player.mount, false],
  ['projetos', 'Meus projetos', 'projects', home.mountProjects, false], ['ajustes', 'Configurações', 'settings', config.mount, false],
];

const root = document.getElementById('app');
let view = null, route = null, els = {};

export const app = {
  version: VERSION,
  go(id) { if (location.hash === '#' + id) render(); else location.hash = id; },
  refresh: () => render(),
};

function shell() {
  const navButton = (id, label, ic) => h('button', { type: 'button', 'data-route': id, onclick: () => app.go(id) }, icon(ic), h('span', {}, label));
  els.title = h('button', { class: 'project-name', type: 'button', onclick: () => app.go('projetos'), title: 'Trocar de projeto' });
  els.save = h('small', { class: 'save-state' });
  els.clock = h('output', { class: 'clock', 'aria-label': 'Posição' }, '00:00.000');
  els.play = button('', togglePlay, { icon: 'play', title: 'Tocar', kind: 'transport-play' });
  els.rec = h('button', { type: 'button', class: 'rec', 'aria-label': 'Gravar', title: 'Gravar', onclick: toggleRecord }, h('i'));
  els.loop = button('', () => commit('Repetição', (p) => (p.loop.on = !p.loop.on), { history: false }), { icon: 'loop', title: 'Repetir trecho', pressed: false });
  els.metro = button('', () => { commit('Metrônomo', (p) => (p.metronome = !p.metronome), { history: false }); if (engine.state === 'playing' && recorder.state === 'idle') engine.play({ from: engine.time() }); }, { icon: 'metronome', title: 'Metrônomo', pressed: false });
  els.undo = button('', () => { const l = undo(); if (l) toast(`Desfeito: ${l}`); }, { icon: 'undo', title: 'Desfazer' });
  els.redo = button('', () => { const l = redo(); if (l) toast(`Refeito: ${l}`); }, { icon: 'redo', title: 'Refazer' });
  els.transport = h('div', { class: 'transport' },
    els.undo, els.redo,
    button('', () => { if (recorder.state === 'idle') engine.seek(0); }, { icon: 'rewind', title: 'Voltar ao início' }),
    els.play, els.rec,
    button('', () => { if (recorder.state !== 'idle') return toggleRecord(); engine.pause(); engine.seek(0); }, { icon: 'stop', title: 'Parar' }),
    els.loop, els.metro);
  els.banner = h('div', { class: 'rec-banner', hidden: true, role: 'status' });
  els.main = h('main', { id: 'view', tabIndex: -1 });
  els.nav = h('nav', { class: 'tabs', 'aria-label': 'Módulos' },
    navButton('inicio', 'Início', 'home'), navButton('pistas', 'Pistas', 'tracks'), navButton('mesa', 'Mesa', 'mixer'), navButton('editor', 'Editor', 'editor'),
    h('button', { type: 'button', class: 'more', onclick: moreMenu }, icon('menu'), h('span', {}, 'Módulos')));
  els.rail = h('nav', { class: 'rail', 'aria-label': 'Todos os módulos' }, ROUTES.map(([id, label, ic, , , short]) => navButton(id, short || label.replace(' de áudio', '').replace(' de músicas', '').replace(' virtuais', ''), ic)));
  root.replaceChildren(
    h('header', { class: 'topbar' }, h('div', { class: 'brand' }, els.title, els.save), els.clock),
    els.rail, els.banner, els.main, els.transport, els.nav);
}

function moreMenu() {
  const s = sheet('Módulos do estúdio');
  s.body.append(h('div', { class: 'modules' }, ROUTES.map(([id, label, ic]) => h('button', { type: 'button', 'aria-current': route === id ? 'page' : undefined, onclick: () => { s.close(); app.go(id); } }, icon(ic), h('span', {}, label)))));
}

async function render() {
  let [id] = location.hash.slice(1).split('/');
  let entry = ROUTES.find((r) => r[0] === id) || ROUTES[0];
  if (entry[4] && !store.project) { toast('Crie ou abra um projeto para usar este módulo.'); entry = ROUTES.find((r) => r[0] === 'inicio'); }
  const changed = route !== entry[0];
  route = entry[0];
  view?.destroy?.();
  view = null;
  els.main.replaceChildren();
  els.main.className = `view-${route}`;
  if (changed) els.main.scrollTop = 0;
  for (const b of root.querySelectorAll('[data-route]')) b.setAttribute('aria-current', b.dataset.route === route ? 'page' : 'false');
  els.transport.hidden = !entry[4];
  document.title = `${entry[1]} · Estúdio de Bolso`;
  try { view = entry[3](els.main, app) || {}; } catch (e) { fail(e); els.main.append(h('p', { class: 'pad' }, 'Esta tela não pôde ser aberta: ' + e.message)); view = {}; }
  paintChrome();
}

function paintChrome() {
  const p = store.project;
  els.title.textContent = p ? p.name : 'Nenhum projeto aberto';
  els.loop.setAttribute('aria-pressed', String(!!p?.loop.on));
  els.metro.setAttribute('aria-pressed', String(!!p?.metronome));
  els.undo.disabled = !store.undo.length || recorder.state !== 'idle';
  els.redo.disabled = !store.redo.length || recorder.state !== 'idle';
  const playing = engine.state === 'playing';
  if (els.play.dataset.playing !== String(playing)) { els.play.dataset.playing = String(playing); els.play.replaceChildren(icon(playing ? 'pause' : 'play')); els.play.setAttribute('aria-label', playing ? 'Pausar' : 'Tocar'); }
  const rec = recorder.state;
  els.rec.dataset.state = rec;
  els.rec.setAttribute('aria-label', rec === 'idle' ? 'Gravar' : 'Parar gravação');
  root.classList.toggle('recording', rec === 'recording');
}

async function togglePlay() {
  if (!store.project) return;
  if (recorder.state !== 'idle') return toggleRecord();
  if (engine.state === 'playing') return engine.pause();
  if (!projectDuration() && !store.project.metronome) return toast('O projeto ainda não tem áudio. Grave, importe um arquivo ou ligue o metrônomo.');
  await engine.play().catch(fail);
}

export async function toggleRecord() {
  if (!store.project) return;
  vibrate(20);
  try {
    if (recorder.state === 'idle') await recorder.start();
    else if (recorder.state !== 'saving') { if (recorder.state === 'arming') return; const n = await recorder.stop(); if (n) toast('Gravação salva no projeto.'); }
  } catch (e) { fail(e); }
}

function frame() {
  const p = store.project;
  let t = engine.state === 'playing' ? engine.time() : engine.position;
  if (recorder.state === 'recording' && recorder.session) {
    const s = recorder.session, now = engine.ctx.currentTime;
    if (now < s.startAt) els.banner.textContent = `Contagem… ${Math.ceil((s.startAt - now) / (60 / p.bpm))}`;
    else { const pos = s.from + now - s.startAt; els.banner.textContent = s.punch && pos < s.punch.in ? 'Pré-rolagem… o punch começa em ' + fmtTime(s.punch.in, false) : `Gravando ${fmtTime(Math.max(0, pos - s.regionStart), false)}`; }
  }
  els.clock.value = fmtTime(t);
  view?.frame?.(t);
  requestAnimationFrame(frame);
}

async function recoveryCheck() {
  const pending = await kv.get('pendingRecording');
  if (!pending) return;
  const p = await projects.get(pending.projectId);
  if (!p) return kv.del('pendingRecording');
  if (await confirmDialog(`Uma gravação do projeto “${p.name}” foi interrompida antes de ser salva. Recuperar o áudio capturado?`, { ok: 'Recuperar gravação', title: 'Gravação interrompida' })) {
    await task('Recuperando gravação…', async () => {
      await openProject(p.id);
      const copy = structuredClone(store.project);
      const n = await recorder.recover(pending, copy);
      commit('Recuperar gravação', (cur) => (cur.tracks = copy.tracks), { kind: 'structure' });
      await saveNow();
      toast(n ? 'Gravação recuperada.' : 'Não havia áudio suficiente para recuperar.');
      app.go('pistas');
    });
  } else if (await confirmDialog('Manter o áudio na biblioteca? Se escolher “Apagar”, ele será removido.', { ok: 'Apagar', danger: true })) {
    const { media } = await import('./storage.js');
    for (const it of pending.items) await media.remove(it.mediaId);
    await kv.del('pendingRecording');
  } else {
    const { media } = await import('./storage.js');
    for (const it of pending.items) await media.repair(it.mediaId);
    await kv.del('pendingRecording');
  }
}

async function boot() {
  shell();
  try {
    await loadSettings();
    const last = await kv.get('lastProject');
    if (last && (await projects.get(last))) await openProject(last);
    else { const [first] = await projects.list(); if (first) await openProject(first.id); }
  } catch (e) { fail(e); }

  on('change', (d) => {
    engine.sync();
    if (d.kind !== 'mix' && recorder.state === 'idle') engine.refresh();
    paintChrome(); view?.change?.(d);
  });
  on('project', () => { engine.stop(); engine.position = 0; render(); });
  on('selection', () => view?.change?.({ kind: 'selection' }));
  on('save', (s) => { els.save.textContent = !store.project ? '' : s === 'salvo' ? 'Salvo no aparelho' : s === 'erro' ? 'Falha ao salvar' : 'Salvando…'; els.save.classList.toggle('error', s === 'erro'); });
  on('transport', () => { paintChrome(); view?.transport?.(); });
  on('recording', (s) => { els.banner.hidden = s === 'idle'; if (s === 'saving') els.banner.textContent = 'Salvando a gravação…'; if (s === 'arming') els.banner.textContent = 'Preparando a entrada…'; paintChrome(); view?.recording?.(s); });
  on('warn', (m) => toast(m, 'warn'));
  on('error', fail);
  emit('save', 'salvo');

  window.addEventListener('hashchange', render);
  window.addEventListener('keydown', (e) => {
    if (e.target.closest('input, textarea, select, dialog') || !store.project) return;
    if (e.code === 'Space' && !e.target.closest('button')) { e.preventDefault(); togglePlay(); }
    else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); e.shiftKey ? redo() : undo(); }
    else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') { e.preventDefault(); redo(); }
  });
  window.addEventListener('beforeunload', (e) => { if (recorder.state !== 'idle' || store.dirty) { e.preventDefault(); e.returnValue = ''; } });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) saveNow();
    else if (recorder.state === 'recording') toast('Confira a gravação: o Android pode interromper o áudio com o app em segundo plano.', 'warn');
  });
  window.addEventListener('error', (e) => console.error(e.error || e.message));
  window.addEventListener('unhandledrejection', (e) => fail(e.reason));

  await render();
  requestAnimationFrame(frame);
  navigator.storage?.persist?.().catch(() => {});
  recoveryCheck().catch(fail);

  if ('serviceWorker' in navigator && !globalThis.Capacitor) {
    navigator.serviceWorker.register('./sw.js').then((reg) => {
      reg.addEventListener('updatefound', () => reg.installing?.addEventListener('statechange', (e) => { if (e.target.state === 'installed' && navigator.serviceWorker.controller) toast('Nova versão pronta. Feche e abra o app para atualizar.'); }));
    }).catch((e) => console.warn('Modo offline indisponível:', e.message));
  }
  window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); app.installPrompt = e; if (route === 'inicio') render(); });
  const { storageEstimate } = await import('./storage.js');
  const s = await storageEstimate();
  if (s.quota && s.free < 200 * 1048576) toast('Pouco espaço de armazenamento. Exporte projetos antigos e libere espaço antes de gravar.', 'warn');
  document.documentElement.classList.toggle('nohaptics', !settings.haptics);
  root.dataset.ready = '1';
  window.estudio = { app, store, engine, recorder }; // usado pelos testes automatizados
}

boot();
