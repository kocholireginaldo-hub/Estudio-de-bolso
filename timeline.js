// Linha do tempo em canvas, compartilhada pelo gravador multipista e pelo editor.
import { h, canvas2d, drawPeaks, fmtTime } from './ui.js';
import { store, commit, trackById, findRegion, projectDuration, emit, carve } from './store.js';
import { media } from './storage.js';
import { engine } from './engine.js';
import { recorder } from './recorder.js';
import { clamp, dbToGain } from './dsp.js';

const RULER = 30;
export const viewState = { zoom: 40, start: 0, tool: 'move', snap: false, selection: null };
const metaCache = new Map();

export function createTimeline({ tracks, laneHeight, onRegionMenu, onSelect, amp = 1, scroller }) {
  const canvas = h('canvas', { class: 'timeline', role: 'img', 'aria-label': 'Linha do tempo das faixas' });
  const el = h('div', { class: 'timeline-wrap' }, canvas);
  let width = 300, dirty = true, drag = null, lastHead = -1, press = 0, lastSelected = null;
  const pointers = new Map();
  const x = (t) => (t - viewState.start) * viewState.zoom;
  const time = (px) => viewState.start + px / viewState.zoom;
  const beat = () => 60 / (store.project?.bpm || 100);
  const snap = (t) => (viewState.snap ? Math.round(t / beat()) * beat() : t);
  const height = () => (laneHeight() === 'fill' ? Math.max(180, el.clientHeight || 260) : RULER + Math.max(1, tracks().length) * laneHeight());
  const lane = () => (laneHeight() === 'fill' ? height() - RULER : laneHeight());

  function meta(id) {
    if (!metaCache.has(id)) { metaCache.set(id, null); media.get(id).then((m) => { m ? metaCache.set(id, m) : metaCache.delete(id); dirty = true; }); }
    return metaCache.get(id);
  }

  function draw(head) {
    const p = store.project;
    if (!p) return;
    const H = height(), g = canvas2d(canvas, width, H), lh = lane(), list = tracks();
    const css = getComputedStyle(el);
    const c = (n) => css.getPropertyValue(n).trim();
    g.fillStyle = c('--well'); g.fillRect(0, 0, width, H);
    // grade: compassos quando cabem, senão segundos
    const bar = beat() * p.beatsPerBar;
    const stepBeat = beat() * viewState.zoom > 14 ? beat() : bar;
    for (let t = Math.floor(viewState.start / stepBeat) * stepBeat; x(t) < width; t += stepBeat) {
      const major = Math.abs(t / bar - Math.round(t / bar)) < 1e-4;
      g.fillStyle = major ? 'rgba(255,255,255,.11)' : 'rgba(255,255,255,.045)';
      g.fillRect(Math.round(x(t)), RULER, 1, H);
    }
    g.fillStyle = c('--panel'); g.fillRect(0, 0, width, RULER);
    const every = [0.1, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300].find((s) => s * viewState.zoom >= 62) || 600;
    g.fillStyle = c('--muted'); g.font = '500 11px Fira, sans-serif'; g.textBaseline = 'middle';
    for (let t = Math.floor(viewState.start / every) * every; x(t) < width; t += every) {
      if (t < 0) continue;
      g.fillRect(Math.round(x(t)), RULER - 7, 1, 7);
      g.fillText(every < 1 ? fmtTime(t).slice(3, -2) : fmtTime(t, false), x(t) + 4, 12);
    }
    const range = (r, color, y, hh) => { if (!r.on) return; const a = r.start ?? r.in, b = r.end ?? r.out; g.fillStyle = color; g.fillRect(x(a), y, (b - a) * viewState.zoom, hh); };
    range(p.loop, 'rgba(84,199,252,.75)', RULER - 4, 4);
    range(p.punch, 'rgba(255,77,79,.85)', RULER - 8, 4);
    range(p.punch, 'rgba(255,77,79,.08)', RULER, H);

    list.forEach((t, i) => {
      const y = RULER + i * lh;
      g.fillStyle = 'rgba(255,255,255,.07)'; g.fillRect(0, y + lh - 1, width, 1);
      for (const r of t.regions) {
        let { start } = r, ly = y;
        if (drag?.type === 'move' && drag.id === r.id) { start = drag.start; ly = RULER + drag.lane * lh; }
        const trim = drag && (drag.type === 'trimL' || drag.type === 'trimR') && drag.id === r.id ? drag.r : r;
        if (trim !== r) start = trim.start;
        const rx = x(start), rw = trim.duration * viewState.zoom;
        if (rx + rw < 0 || rx > width) continue;
        const selected = store.selection.regionId === r.id;
        g.save();
        g.beginPath(); g.roundRect(rx + 0.5, ly + 2, Math.max(2, rw - 1), lh - 5, 6); g.clip();
        g.globalAlpha = t.mute ? 0.4 : 1;
        g.fillStyle = t.color + '2b'; g.fillRect(rx, ly, rw, lh);
        const m = meta(r.mediaId);
        if (m) { g.fillStyle = t.color; drawPeaks(g, m.peaks, m.sampleRate, trim.offset, trim.duration, rx, ly + 16, rw, lh - 22, dbToGain(r.gain) * amp, -rx, width - rx); }
        // fades
        g.strokeStyle = 'rgba(255,255,255,.75)'; g.lineWidth = 1.2; g.beginPath();
        if (r.fadeIn > 0.02) { g.moveTo(rx, ly + lh - 4); g.lineTo(rx + r.fadeIn * viewState.zoom, ly + 16); }
        if (r.fadeOut > 0.02) { g.moveTo(rx + rw - r.fadeOut * viewState.zoom, ly + 16); g.lineTo(rx + rw, ly + lh - 4); }
        g.stroke();
        g.globalAlpha = 1;
        g.fillStyle = t.color; g.fillRect(rx, ly + 2, rw, 13);
        g.fillStyle = '#14181d'; g.font = '700 10px Fira, sans-serif';
        g.fillText((t.frozen ? '❄ ' : '') + (r.name || m?.name || 'Áudio') + (Math.abs(r.gain) > 0.05 ? `  ${r.gain > 0 ? '+' : ''}${r.gain.toFixed(1)} dB` : ''), Math.max(4, rx + 6), ly + 9);
        g.restore();
        if (selected) { g.strokeStyle = '#fff'; g.lineWidth = 2; g.beginPath(); g.roundRect(rx + 1, ly + 2.5, Math.max(2, rw - 2), lh - 6, 6); g.stroke();
          g.fillStyle = '#fff'; g.fillRect(rx + 3, ly + lh / 2 - 8, 3, 18); g.fillRect(rx + rw - 6, ly + lh / 2 - 8, 3, 18); }
      }
      if (t.automation.length) {
        g.strokeStyle = '#ffb427'; g.lineWidth = 1.5; g.beginPath();
        const yy = (db) => y + 18 + (-clamp(db, -30, 0) / 30) * (lh - 24);
        g.moveTo(0, yy(t.automation[0].db));
        for (const a of t.automation) g.lineTo(x(a.t), yy(a.db));
        g.lineTo(width, yy(t.automation[t.automation.length - 1].db)); g.stroke();
      }
    });
    // gravação em andamento
    if (recorder.state === 'recording' && recorder.session) {
      const s = recorder.session, a = s.regionStart, b = Math.max(a, head);
      list.forEach((t, i) => {
        if (!s.items.some((it) => it.trackId === t.id)) return;
        g.fillStyle = 'rgba(255,77,79,.32)'; g.fillRect(x(a), RULER + i * lh + 2, (b - a) * viewState.zoom, lh - 5);
      });
    }
    const sel = viewState.selection;
    if (sel) {
      const i = list.findIndex((t) => t.id === sel.trackId);
      if (i >= 0) { g.fillStyle = 'rgba(84,199,252,.25)'; g.fillRect(x(sel.start), RULER + i * lh, (sel.end - sel.start) * viewState.zoom, lh - 1);
        g.fillStyle = '#54c7fc'; for (const e of [sel.start, sel.end]) { g.fillRect(x(e) - 1, RULER + i * lh, 2, lh - 1); g.beginPath(); g.arc(x(e), RULER + i * lh + lh / 2, 6, 0, 7); g.fill(); } }
    }
    const hx = Math.round(x(head));
    if (hx >= 0 && hx <= width) { g.fillStyle = recorder.state === 'recording' ? '#ff4d4f' : '#fff'; g.fillRect(hx, 0, 2, H); g.beginPath(); g.moveTo(hx - 6, 0); g.lineTo(hx + 8, 0); g.lineTo(hx + 1, 9); g.fill(); }
  }

  function hit(px, py) {
    const list = tracks(), i = Math.floor((py - RULER) / lane()), t = list[i];
    if (!t) return { track: null, lane: i };
    const at = time(px);
    const r = [...t.regions].reverse().find((q) => at >= q.start - 8 / viewState.zoom && at <= q.start + q.duration + 8 / viewState.zoom);
    return { track: t, lane: i, region: r };
  }

  const pos = (e) => { const r = canvas.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };

  canvas.addEventListener('pointerdown', (e) => {
    canvas.setPointerCapture(e.pointerId);
    const [px, py] = pos(e);
    pointers.set(e.pointerId, [px, py]);
    clearTimeout(press);
    if (pointers.size === 2) { const [a, b] = [...pointers.values()]; drag = { type: 'pinch', dist: Math.max(20, Math.abs(a[0] - b[0])), zoom: viewState.zoom, mid: time((a[0] + b[0]) / 2) }; return; }
    if (py < RULER) { drag = { type: 'seek' }; if (recorder.state === 'idle') engine.seek(Math.max(0, snap(time(px)))); return; }
    const info = hit(px, py), at = time(px);
    const base = { px, py, cx: e.clientX, cy: e.clientY, start: viewState.start, scroll: scroller?.()?.scrollTop || 0, moved: false };
    if (info.track) store.selection = { trackId: info.track.id, regionId: info.region?.id || null };
    if (viewState.tool === 'select' && info.track) {
      const s = viewState.selection;
      if (s && s.trackId === info.track.id && Math.abs(x(s.start) - px) < 18) drag = { ...base, type: 'select', anchor: s.end, trackId: s.trackId };
      else if (s && s.trackId === info.track.id && Math.abs(x(s.end) - px) < 18) drag = { ...base, type: 'select', anchor: s.start, trackId: s.trackId };
      else drag = { ...base, type: 'select', anchor: Math.max(0, snap(at)), trackId: info.track.id, fresh: true };
    } else if (info.region && recorder.state === 'idle') {
      const r = info.region, selected = lastSelected === r.id;
      const left = Math.abs(x(r.start) - px) < 16, right = Math.abs(x(r.start + r.duration) - px) < 16;
      store.selection.regionId = r.id;
      if (info.track.frozen) drag = { ...base, type: 'pan' };
      else if (selected && (left || right)) drag = { ...base, type: left ? 'trimL' : 'trimR', id: r.id, r: { ...r }, orig: { ...r } };
      else if (selected) drag = { ...base, type: 'move', id: r.id, start: r.start, orig: r.start, lane: info.lane, from: info.lane, grab: at - r.start };
      else drag = { ...base, type: 'pan', pick: r.id };
      press = setTimeout(() => { if (drag && !drag.moved) { drag = null; lastSelected = r.id; select(); onRegionMenu?.(info.track, r); } }, 550);
    } else drag = { ...base, type: 'pan', tap: at };
    select();
  });

  const select = () => { dirty = true; onSelect?.(); emit('selection'); };

  canvas.addEventListener('pointermove', (e) => {
    if (!pointers.has(e.pointerId)) return;
    const [px, py] = pos(e);
    pointers.set(e.pointerId, [px, py]);
    if (!drag) return;
    dirty = true;
    if (drag.type === 'pinch') {
      if (pointers.size < 2) return;
      const [a, b] = [...pointers.values()];
      viewState.zoom = clamp((drag.zoom * Math.max(20, Math.abs(a[0] - b[0]))) / drag.dist, 2, 2000);
      viewState.start = Math.max(0, drag.mid - (a[0] + b[0]) / 2 / viewState.zoom);
      return;
    }
    if (drag.type === 'seek') { if (recorder.state === 'idle') engine.seek(Math.max(0, snap(time(px)))); return; }
    const dx = e.clientX - drag.cx, dy = e.clientY - drag.cy;
    if (!drag.moved && Math.hypot(dx, dy) < 7) return;
    drag.moved = true; clearTimeout(press);
    if (drag.type === 'pan') { viewState.start = Math.max(0, drag.start - dx / viewState.zoom); const s = scroller?.(); if (s) s.scrollTop = drag.scroll - dy; }
    else if (drag.type === 'select') {
      const t = Math.max(0, snap(time(px)));
      viewState.selection = { trackId: drag.trackId, start: Math.min(drag.anchor, t), end: Math.max(drag.anchor, t) };
      onSelect?.();
    } else if (drag.type === 'move') {
      drag.start = Math.max(0, snap(time(px) - drag.grab));
      drag.lane = clamp(Math.floor((py - RULER) / lane()), 0, tracks().length - 1);
      if (tracks()[drag.lane]?.frozen) drag.lane = drag.from;
    } else {
      const m = meta(drag.orig.mediaId), o = drag.orig, t = snap(time(px));
      if (drag.type === 'trimL') {
        const ns = clamp(t, Math.max(0, o.start - o.offset), o.start + o.duration - 0.05);
        drag.r = { ...o, start: ns, offset: o.offset + (ns - o.start), duration: o.duration - (ns - o.start) };
      } else drag.r = { ...o, duration: clamp(t - o.start, 0.05, (m?.duration || o.offset + o.duration) - o.offset) };
    }
  });

  const end = (e) => {
    pointers.delete(e.pointerId); clearTimeout(press);
    const d = drag; drag = null; dirty = true;
    if (!d) return;
    if (d.type === 'pan' && !d.moved) {
      if (d.pick) { lastSelected = d.pick; store.selection.regionId = d.pick; }
      else { lastSelected = null; store.selection.regionId = null; if (recorder.state === 'idle') engine.seek(Math.max(0, snap(d.tap))); }
      select();
    } else if (d.type === 'select' && !d.moved && d.fresh) { viewState.selection = null; if (recorder.state === 'idle') engine.seek(d.anchor); select(); }
    else if (d.type === 'move' && d.moved) {
      const target = tracks()[d.lane];
      commit('Mover trecho', (p) => {
        const f = findRegion(d.id, p);
        if (!f) return;
        f.region.start = d.start;
        if (target && target.id !== f.track.id) { f.track.regions = f.track.regions.filter((r) => r.id !== d.id); trackById(target.id, p).regions.push(f.region); }
        const t = findRegion(d.id, p).track;
        carve(t, d.start, d.start + f.region.duration, d.id);
      }, { kind: 'structure' });
    } else if ((d.type === 'trimL' || d.type === 'trimR') && d.moved) {
      commit('Ajustar bordas', (p) => { const f = findRegion(d.id, p); if (f) { Object.assign(f.region, d.r); carve(f.track, d.r.start, d.r.start + d.r.duration, d.id); } }, { kind: 'structure' });
    }
  };
  canvas.addEventListener('pointerup', end);
  canvas.addEventListener('pointercancel', (e) => { drag = null; pointers.delete(e.pointerId); clearTimeout(press); dirty = true; });
  canvas.addEventListener('wheel', (e) => {
    e.preventDefault(); dirty = true;
    if (e.ctrlKey || e.metaKey) api.zoom(e.deltaY < 0 ? 1.2 : 1 / 1.2, time(pos(e)[0]));
    else if (Math.abs(e.deltaX) > Math.abs(e.deltaY) || e.shiftKey) viewState.start = Math.max(0, viewState.start + (e.deltaX || e.deltaY) / viewState.zoom);
    else { const s = scroller?.(); if (s) s.scrollTop += e.deltaY; }
  }, { passive: false });

  const ro = new ResizeObserver(() => { width = el.clientWidth || 300; dirty = true; });
  ro.observe(el);

  const api = {
    el,
    invalidate() { dirty = true; },
    zoom(f, around = time(width / 2)) { const px = (around - viewState.start) * viewState.zoom; viewState.zoom = clamp(viewState.zoom * f, 2, 2000); viewState.start = Math.max(0, around - px / viewState.zoom); dirty = true; },
    fit(from = 0, to = Math.max(4, projectDuration())) { viewState.zoom = clamp((width - 12) / Math.max(0.2, to - from), 2, 2000); viewState.start = from; dirty = true; },
    frame(head) {
      const moving = engine.state === 'playing' || recorder.state === 'recording';
      if (moving && !drag && (x(head) > width * 0.92 || x(head) < 0)) { viewState.start = Math.max(0, head - (width * 0.1) / viewState.zoom); dirty = true; }
      if (dirty || head !== lastHead || recorder.state === 'recording') { dirty = false; lastHead = head; draw(head); }
    },
    destroy() { ro.disconnect(); clearTimeout(press); },
  };
  return api;
}
