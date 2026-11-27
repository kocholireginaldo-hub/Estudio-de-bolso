// Player: fila, progresso, volume e repetição. Usa o elemento de áudio do sistema,
// que transmite o arquivo sem carregá-lo inteiro e aparece nos controles de mídia do Android.
import { h, button, fmtTime, fail, icon, empty, canvas2d, drawPeaks } from './ui.js';
import { media } from './storage.js';
import { engine } from './engine.js';

const audio = new Audio();
audio.preload = 'metadata';
const state = { queue: [], index: -1, repeat: 'off', url: '' };
const listeners = new Set();
const notify = () => listeners.forEach((f) => f());
for (const ev of ['timeupdate', 'play', 'pause', 'loadedmetadata']) audio.addEventListener(ev, notify);
audio.addEventListener('ended', () => {
  if (state.repeat === 'one') { audio.currentTime = 0; audio.play(); }
  else if (state.index + 1 < state.queue.length) step(1).catch(fail);
  else if (state.repeat === 'all') load(0).catch(fail);
  else notify();
});

export const nowPlaying = () => (audio.paused ? null : state.queue[state.index]?.id);
const current = () => state.queue[state.index];

async function load(i) {
  const m = state.queue[i];
  if (!m) return;
  engine.pause();
  const blob = await media.blob(m.id);
  if (!blob) throw new Error('Arquivo de áudio ausente.');
  URL.revokeObjectURL(state.url);
  state.index = i; state.url = URL.createObjectURL(blob); audio.src = state.url;
  await audio.play();
  if ('mediaSession' in navigator) {
    navigator.mediaSession.metadata = new MediaMetadata({ title: m.name, album: m.category, artist: 'Estúdio de Bolso' });
    navigator.mediaSession.setActionHandler('previoustrack', () => step(-1));
    navigator.mediaSession.setActionHandler('nexttrack', () => step(1));
  }
  notify();
}
export async function playList(list, i) {
  if (current()?.id === list[i].id && state.url) { state.queue = [...list]; state.index = i; return audio.paused ? audio.play() : audio.pause(); }
  state.queue = [...list];
  return load(i);
}
function step(d) {
  if (d < 0 && audio.currentTime > 3) { audio.currentTime = 0; return Promise.resolve(); }
  const n = state.index + d;
  return load(n < 0 ? 0 : Math.min(state.queue.length - 1, n));
}
const toggle = () => (audio.paused ? audio.play() : audio.pause());

function controls(full) {
  const play = button('', () => toggle()?.catch?.(fail), { icon: 'play', title: 'Tocar', kind: 'round big' });
  const seek = h('input', { type: 'range', min: 0, max: 1000, value: 0, 'aria-label': 'Progresso', oninput: () => { if (audio.duration) audio.currentTime = (seek.value / 1000) * audio.duration; } });
  const time = h('output', {}), title = h('b', {});
  const repeat = button('', () => { state.repeat = { off: 'all', all: 'one', one: 'off' }[state.repeat]; notify(); }, { icon: 'loop', title: 'Repetição' });
  const repeatText = h('small', {});
  const vol = h('input', { type: 'range', min: 0, max: 1, step: 0.01, value: audio.volume, 'aria-label': 'Volume do player', oninput: () => (audio.volume = Number(vol.value)) });
  const el = h('div', { class: full ? 'player-full' : 'mini-player' }, title,
    h('div', { class: 'seek' }, seek, time),
    h('div', { class: 'row center' }, button('', () => step(-1).catch(fail), { icon: 'left', title: 'Anterior' }), button('', () => (audio.currentTime = Math.max(0, audio.currentTime - 10)), { icon: 'undo', title: 'Voltar 10 segundos' }), play,
      button('', () => (audio.currentTime = Math.min(audio.duration || 0, audio.currentTime + 10)), { icon: 'redo', title: 'Avançar 10 segundos' }), button('', () => step(1).catch(fail), { icon: 'right', title: 'Próxima' })),
    full ? h('div', { class: 'row center' }, repeat, repeatText) : null,
    full ? h('label', { class: 'slider' }, h('span', {}, 'Volume'), vol, h('output', {}, '')) : null);
  let playing = null;
  const paint = () => {
    const m = current();
    el.hidden = !full && !m;
    title.textContent = m ? m.name : 'Nada tocando';
    const d = Number.isFinite(audio.duration) ? audio.duration : m?.duration || 0;
    if (document.activeElement !== seek) seek.value = d ? Math.round((audio.currentTime / d) * 1000) : 0;
    time.value = `${fmtTime(audio.currentTime, false)} / ${fmtTime(d, false)}`;
    if (playing !== !audio.paused) { playing = !audio.paused; play.replaceChildren(icon(playing ? 'pause' : 'play')); play.setAttribute('aria-label', playing ? 'Pausar' : 'Tocar'); }
    repeatText.textContent = { off: 'Sem repetição', all: 'Repetir a fila', one: 'Repetir esta faixa' }[state.repeat];
    repeat.setAttribute('aria-pressed', String(state.repeat !== 'off'));
  };
  return { el, paint };
}

export function miniPlayer(onChange) {
  const c = controls(false);
  let last = null;
  const fn = () => { if (!c.el.isConnected) return listeners.delete(fn); c.paint(); if (nowPlaying() !== last) { last = nowPlaying(); onChange?.(); } };
  listeners.add(fn); c.paint();
  return c.el;
}

export function mount(root, app) {
  const c = controls(true), wave = h('canvas', { class: 'player-wave', 'aria-hidden': 'true' }), queue = h('div', { class: 'list' });
  let key = '';
  const paint = () => {
    c.paint();
    const m = current();
    const w = root.clientWidth - 32;
    if (w > 0) {
      const g = canvas2d(wave, Math.min(w, 720), 120);
      g.clearRect(0, 0, 720, 120);
      if (m?.peaks?.length) {
        const width = Math.min(w, 720), pos = audio.duration ? audio.currentTime / audio.duration : 0;
        g.fillStyle = '#4a5667'; drawPeaks(g, m.peaks, m.sampleRate, 0, m.duration, 0, 0, width, 120);
        g.fillStyle = '#54c7fc'; drawPeaks(g, m.peaks, m.sampleRate, 0, m.duration, 0, 0, width, 120, 1, 0, width * pos);
      }
    }
    const k = state.queue.map((x) => x.id).join() + state.index;
    if (k !== key) {
      key = k;
      queue.replaceChildren(...state.queue.map((x, i) => h('div', { class: 'item', 'aria-current': i === state.index ? 'true' : undefined }, h('button', { type: 'button', class: 'main', onclick: () => load(i).catch(fail) }, h('b', {}, x.name), h('small', {}, `${x.category} · ${fmtTime(x.duration, false)}`)))));
    }
  };
  const fn = () => { if (!c.el.isConnected) return listeners.delete(fn); paint(); };
  listeners.add(fn);
  const body = h('div', { class: 'page' }, h('h1', {}, 'Player'), wave, c.el, h('h2', {}, 'Fila'), queue);
  root.append(body);
  if (!state.queue.length) media.list().then((l) => {
    state.queue = l.filter((m) => !m.incomplete); paint();
    if (!state.queue.length) body.append(empty('Nenhum áudio ainda', 'Importe músicas na biblioteca para ouvir aqui.', button('Abrir biblioteca', () => app.go('biblioteca'), { icon: 'library', kind: 'primary' })));
    else queue.prepend(button('Tocar tudo', () => load(0).catch(fail), { icon: 'play', kind: 'primary' }));
  });
  requestAnimationFrame(paint);
  return {};
}
