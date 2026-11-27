// Componentes de interface compartilhados (toque primeiro).
import { clamp } from './dsp.js';

export function h(tag, props = {}, ...children) {
  const svg = tag === 'svg';
  const el = svg ? document.createElementNS('http://www.w3.org/2000/svg', tag) : document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k === 'html') el.innerHTML = v; // apenas para marcação estática (ícones)
    else if (k === 'style') el.style.cssText = v;
    else if (k in el && !svg && k !== 'list') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat(3)) if (c !== null && c !== undefined && c !== false) el.append(c.nodeType ? c : String(c));
  return el;
}

const PATHS = {
  home: 'M4 11l8-7 8 7M6 10v10h4v-6h4v6h4V10', tracks: 'M3 6h11M3 12h18M3 18h8M18 4v4M15 16v4', mixer: 'M6 3v18M12 3v18M18 3v18M3.500 8h5M9.500 15h5M15.500 10h5',
  editor: 'M3 12h2l2-6 3 14 3-17 3 13 2-4h3', ai: 'M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.200-1.800zM19 15l.9 2.1L22 18l-2.1.9L19 21l-.9-2.1L16 18l2.100-.9z',
  voice: 'M9 5a3 3 0 016 0v6a3 3 0 01-6 0zM5 11a7 7 0 0014 0M12 18v3M8 21h8', beat: 'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z',
  piano: 'M3 5h18v14H3zM8 5v9M13 5v9M17 5v9M8 14v5M13 14v5', library: 'M4 4h4v16H4zM10 4h4v16h-4zM16 5l4-1 1 15-4 1z', player: 'M12 3a9 9 0 100 18 9 9 0 000-18zM10 8l6 4-6 4z',
  projects: 'M3 6h7l2 2h9v11H3z', settings: 'M4 7h10M18 7h2M4 17h2M10 17h10M16 4v6M8 14v6', more: 'M5 12h.01M12 12h.01M19 12h.01',
  record: 'M12 6a6 6 0 100 12 6 6 0 000-12z', play: 'M7 4l13 8-13 8z', pause: 'M8 5v14M16 5v14', stop: 'M6 6h12v12H6z', rewind: 'M6 5v14M19 5l-10 7 10 7z', loop: 'M4 12V9a3 3 0 013-3h12l-3-3M20 12v3a3 3 0 01-3 3H5l3 3',
  metronome: 'M8 3h8l3 18H5zM12 15l5-9M7 15h10', undo: 'M9 7L4 12l5 5M4 12h10a6 6 0 016 6', redo: 'M15 7l5 5-5 5M20 12H10a6 6 0 00-6 6',
  plus: 'M12 5v14M5 12h14', minus: 'M5 12h14', trash: 'M4 7h16M10 7V4h4v3M6 7l1 14h10l1-14', copy: 'M8 8h12v12H8zM16 8V4H4v12h4', cut: 'M6 6a2.5 2.5 0 100 .1M6 18a2.5 2.5 0 100 .1M8 8l12 10M8 16L20 6',
  paste: 'M8 4h8v4H8zM8 6H5v15h14V6h-3', split: 'M12 3v18M8 8l-4 4 4 4M16 8l4 4-4 4', merge: 'M4 12h6M20 12h-6M7 9l3 3-3 3M17 9l-3 3 3 3', close: 'M6 6l12 12M18 6L6 18',
  up: 'M6 15l6-6 6 6', down: 'M6 9l6 6 6-6', left: 'M15 6l-6 6 6 6', right: 'M9 6l6 6-6 6', star: 'M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1-4.4-4.3 6.100-.9z',
  upload: 'M12 16V4M7 9l5-5 5 5M4 16v4h16v-4', download: 'M12 4v12M7 11l5 5 5-5M4 16v4h16v-4', share: 'M16 6a2 2 0 100-.1M6 12a2 2 0 100-.1M16 18a2 2 0 100-.1M8 11l6-4M8 13l6 4',
  mic: 'M9 5a3 3 0 016 0v6a3 3 0 01-6 0zM5 11a7 7 0 0014 0M12 18v3', headphones: 'M4 15v-3a8 8 0 0116 0v3M4 14h4v6H4zM16 14h4v6h-4z', check: 'M4 12l5 5L20 6',
  zoomIn: 'M10 4a6 6 0 100 12 6 6 0 000-12zM15 15l5 5M10 7v6M7 10h6', zoomOut: 'M10 4a6 6 0 100 12 6 6 0 000-12zM15 15l5 5M7 10h6', fit: 'M3 8V4h4M21 8V4h-4M3 16v4h4M21 16v4h-4M8 12h8',
  freeze: 'M12 3v18M4 7.5l16 9M20 7.5l-16 9', save: 'M5 4h11l3 3v13H5zM8 4v6h8M8 20v-6h8v6', edit: 'M4 20l4-1L20 7l-3-3L5 16z', menu: 'M4 7h16M4 12h16M4 17h16', fx: 'M3 12h4l2-7 4 14 2-7h6', help: 'M12 3a9 9 0 100 18 9 9 0 000-18zM9.500 9a2.500 2.500 0 114 2c-1 .7-1.500 1.200-1.500 2.500M12 17h.01',
};
export const icon = (name) => h('span', { class: 'icon', 'aria-hidden': 'true', html: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="${PATHS[name] || PATHS.more}"/></svg>` });

export const button = (label, onclick, { icon: ic, kind = '', title, disabled, pressed } = {}) =>
  h('button', { type: 'button', class: `btn ${kind}${label ? '' : ' icon-only'}`, onclick, title: title || undefined, 'aria-label': label ? undefined : title, disabled, 'aria-pressed': pressed === undefined ? undefined : String(pressed) }, ic ? icon(ic) : null, label ? h('span', {}, label) : null);

export const fmtTime = (s, ms = true) => {
  s = Math.max(0, s || 0);
  const m = Math.floor(s / 60), sec = Math.floor(s % 60);
  const base = `${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
  return ms ? `${base}.${String(Math.floor((s % 1) * 1000)).padStart(3, '0')}` : base;
};
export const fmtBytes = (b) => (b >= 1073741824 ? (b / 1073741824).toFixed(1) + ' GB' : b >= 1048576 ? (b / 1048576).toFixed(1) + ' MB' : Math.ceil(b / 1024) + ' KB');
export const fmtDb = (v) => (v <= -60 ? '−∞' : `${v > 0 ? '+' : ''}${v.toFixed(1)}`);

export function vibrate(ms = 8) { if (!document.documentElement.classList.contains('nohaptics')) navigator.vibrate?.(ms); }

/* ---------- Avisos, tarefas e diálogos ---------- */
// Avisos precisam estar dentro do diálogo aberto para não ficarem atrás dele.
function layer(id, props) {
  const box = document.getElementById(id) || h('div', { id, ...props });
  const host = [...document.querySelectorAll('dialog[open]')].pop() || document.body;
  if (box.parentNode !== host) host.append(box);
  return box;
}
export function toast(message, kind = 'info') {
  const box = layer('toasts', { role: 'status', 'aria-live': 'polite' });
  const t = h('button', { class: `toast ${kind}`, type: 'button', onclick: () => t.remove() }, message);
  box.append(t);
  while (box.children.length > 3) box.firstChild.remove();
  setTimeout(() => t.remove(), kind === 'error' ? 8000 : 3800);
}
export const fail = (e) => { console.warn(e); toast(e?.message || String(e), 'error'); };

/** Executa uma operação demorada mostrando o andamento sem travar a tela. */
export async function task(label, fn) {
  const box = layer('tasks', { 'aria-live': 'polite' });
  const text = h('span', {}, label), el = h('div', { class: 'task' }, h('i', { class: 'spinner' }), text);
  box.append(el);
  try { return await fn((m) => (text.textContent = m)); }
  catch (e) { fail(e); return undefined; }
  finally { el.remove(); }
}

export function sheet(title, { wide = false, onClose } = {}) {
  const body = h('div', { class: 'sheet-body' });
  const heading = h('h2', {}, title);
  const dlg = h('dialog', { class: `sheet${wide ? ' wide' : ''}` },
    h('header', {}, heading, button('', () => close(), { icon: 'close', title: 'Fechar', kind: 'ghost' })), body);
  let closed = false;
  const close = (v) => { if (closed) return; closed = true; for (const id of ['toasts', 'tasks']) { const box = dlg.querySelector('#' + id); if (box) document.body.append(box); } dlg.close(); dlg.remove(); onClose?.(v); };
  dlg.addEventListener('cancel', (e) => { e.preventDefault(); close(); });
  dlg.addEventListener('pointerdown', (e) => { if (e.target === dlg) { const r = dlg.getBoundingClientRect(); if (e.clientY < r.top || e.clientY > r.bottom || e.clientX < r.left || e.clientX > r.right) close(); } });
  document.body.append(dlg);
  dlg.showModal();
  return { el: dlg, body, close, title: (t) => (heading.textContent = t) };
}

export function confirmDialog(message, { ok = 'Confirmar', danger = false, title = 'Confirmar' } = {}) {
  return new Promise((resolve) => {
    const s = sheet(title, { onClose: (v) => resolve(!!v) });
    s.body.append(h('p', {}, message), h('div', { class: 'row end' }, button('Cancelar', () => s.close(false)), button(ok, () => s.close(true), { kind: danger ? 'danger' : 'primary' })));
  });
}

export function promptDialog(title, value = '', { ok = 'Salvar', type = 'text', hint } = {}) {
  return new Promise((resolve) => {
    const s = sheet(title, { onClose: (v) => resolve(typeof v === 'string' ? v : null) });
    const input = h('input', { type, value, class: 'text', 'aria-label': title, maxLength: 120 });
    s.body.append(h('form', { onsubmit: (e) => { e.preventDefault(); s.close(input.value.trim()); } }, input, hint ? h('p', { class: 'hint' }, hint) : null,
      h('div', { class: 'row end' }, button('Cancelar', () => s.close(null)), h('button', { type: 'submit', class: 'btn primary' }, ok))));
    setTimeout(() => { input.focus(); input.select(); }, 30);
  });
}

/** Lista de ações em uma folha inferior. items: [label, icon, fn, kind] */
export function menu(title, items) {
  const s = sheet(title);
  s.body.append(h('div', { class: 'menu' }, items.filter(Boolean).map(([label, ic, fn, kind]) => button(label, () => { s.close(); Promise.resolve(fn()).catch(fail); }, { icon: ic, kind }))));
  return s;
}

export function pickFiles(accept, multiple = true) {
  return new Promise((resolve) => {
    const i = h('input', { type: 'file', accept, multiple, hidden: true, onchange: () => { resolve([...i.files]); i.remove(); } });
    i.addEventListener('cancel', () => { resolve([]); i.remove(); });
    document.body.append(i); i.click();
  });
}

/* ---------- Controles ---------- */
export function select(options, value, onChange, label) {
  const s = h('select', { class: 'select', 'aria-label': label, onchange: () => { const hit = options.find((o) => String(o[0]) === s.value); onChange(hit[0]); } },
    options.map(([v, l]) => h('option', { value: String(v) }, l)));
  s.value = String(value);
  return s;
}
export const field = (label, control, hint) => h('label', { class: 'field' }, h('span', {}, label), control, hint ? h('small', {}, hint) : null);
export function toggle(label, checked, onChange, hint) {
  const box = h('input', { type: 'checkbox', checked, role: 'switch', onchange: () => onChange(box.checked) });
  return h('label', { class: 'switch' }, h('span', {}, label, hint ? h('small', {}, hint) : null), box);
}
export function segmented(options, value, onChange, label) {
  const el = h('div', { class: 'segmented', role: 'group', 'aria-label': label });
  const paint = (v) => [...el.children].forEach((b, i) => b.setAttribute('aria-pressed', String(options[i][0] === v)));
  el.append(...options.map(([v, l]) => h('button', { type: 'button', onclick: () => { paint(v); onChange(v); } }, l)));
  paint(value);
  return el;
}

/** Controle deslizante a partir de uma especificação {label,min,max,step,unit,log,def}. */
export function slider(spec, value, onInput) {
  const log = spec.log && spec.min > 0;
  const toPos = (v) => (log ? Math.log(v / spec.min) / Math.log(spec.max / spec.min) : (v - spec.min) / (spec.max - spec.min));
  const fromPos = (p) => { const v = log ? spec.min * Math.pow(spec.max / spec.min, p) : spec.min + p * (spec.max - spec.min); const st = spec.step || 0.01; return clamp(+(Math.round(v / st) * st).toFixed(4), spec.min, spec.max); };
  const fmt = spec.format || ((v) => spec.unit === '%' ? `${Math.round(v * 100)}%` : spec.unit === 'Hz' && v >= 1000 ? `${(v / 1000).toFixed(v >= 10000 ? 1 : 2)} kHz` : `${+v.toFixed(spec.step >= 1 ? 0 : spec.step >= 0.1 ? 1 : 2)}${spec.unit ? ' ' + spec.unit : ''}`);
  const out = h('output', {}, fmt(value));
  const input = h('input', { type: 'range', min: 0, max: 1000, step: 1, value: Math.round(toPos(value) * 1000), 'aria-label': spec.label });
  input.addEventListener('input', () => { const v = fromPos(input.value / 1000); out.textContent = fmt(v); input.setAttribute('aria-valuetext', fmt(v)); onInput(v); });
  const label = h('span', { title: spec.def !== undefined ? 'Toque duas vezes para restaurar' : '' }, spec.label);
  if (spec.def !== undefined) label.addEventListener('dblclick', (e) => { e.preventDefault(); input.value = Math.round(toPos(spec.def) * 1000); out.textContent = fmt(spec.def); onInput(spec.def); });
  const el = h('div', { class: 'slider' }, label, input, out);
  el.set = (v) => { input.value = Math.round(toPos(v) * 1000); out.textContent = fmt(v); };
  return el;
}

/* Fader com escala de console: 0 dB a 75% do curso. Arraste relativo evita saltos acidentais. */
const dbToPos = (db) => (db >= 0 ? 0.75 + (db / 12) * 0.25 : db >= -20 ? 0.35 + ((db + 20) / 20) * 0.4 : ((db + 60) / 40) * 0.35);
const posToDb = (p) => (p >= 0.75 ? ((p - 0.75) / 0.25) * 12 : p >= 0.35 ? -20 + ((p - 0.35) / 0.4) * 20 : -60 + (p / 0.35) * 40);
export function fader(value, onInput, label) {
  let v = value, drag = null, tapAt = 0;
  const cap = h('div', { class: 'cap' });
  const el = h('div', { class: 'fader', role: 'slider', tabIndex: 0, 'aria-label': label, 'aria-orientation': 'vertical', 'aria-valuemin': -60, 'aria-valuemax': 12 },
    h('div', { class: 'scale' }, [12, 6, 0, -10, -20, -40, -60].map((d) => h('b', { style: `--p:${dbToPos(d)}` }, d === -60 ? '∞' : Math.abs(d)))), h('div', { class: 'slot' }), cap);
  const paint = () => { el.style.setProperty('--p', dbToPos(v)); el.setAttribute('aria-valuenow', v.toFixed(1)); el.setAttribute('aria-valuetext', fmtDb(v) + ' dB'); };
  const update = (n) => { n = Math.round(clamp(n, -60, 12) * 10) / 10; if (n === v) return; if ((v < 0 && n >= 0) || (v > 0 && n <= 0)) vibrate(); v = n; paint(); onInput(v); };
  el.addEventListener('pointerdown', (e) => {
    e.preventDefault(); el.setPointerCapture(e.pointerId);
    const now = performance.now();
    if (now - tapAt < 300) { update(0); tapAt = 0; return; }
    tapAt = now; drag = { y: e.clientY, p: dbToPos(v), h: el.clientHeight - 40 };
  });
  el.addEventListener('pointermove', (e) => { if (drag && Math.abs(e.clientY - drag.y) > 2) { tapAt = 0; update(posToDb(clamp(drag.p + (drag.y - e.clientY) / drag.h, 0, 1))); } });
  el.addEventListener('pointerup', () => (drag = null));
  el.addEventListener('pointercancel', () => (drag = null));
  el.addEventListener('keydown', (e) => { const step = { ArrowUp: 0.5, ArrowDown: -0.5, PageUp: 6, PageDown: -6 }[e.key]; if (step) { e.preventDefault(); update(v + step); } if (e.key === 'Home') update(0); });
  paint();
  el.set = (n) => { if (!drag) { v = n; paint(); } };
  return el;
}

/** Medidor de pico + RMS com retenção e indicador de clipping. */
export function meter(label = 'Nível') {
  const rms = h('i', { class: 'rms' }), pk = h('i', { class: 'pk' }), clip = h('button', { type: 'button', class: 'clip', title: 'Indicador de clipping (toque para limpar)', 'aria-label': 'Limpar clipping', onclick: () => clip.classList.remove('on') });
  const el = h('div', { class: 'meter', 'aria-label': label }, clip, h('div', { class: 'ladder' }, rms, pk));
  let hold = -90, holdAt = 0, shown = -90;
  const pos = (db) => clamp((db + 60) / 60, 0, 1);
  el.update = ({ peak, rms: r }) => {
    const now = performance.now();
    shown = Math.max(r, shown - 1.6);
    if (peak >= hold || now - holdAt > 1200) { hold = peak; holdAt = now; }
    rms.style.transform = `scaleY(${1 - pos(shown)})`;
    pk.style.bottom = `${pos(hold) * 100}%`; pk.style.opacity = hold > -59 ? 1 : 0;
    if (peak > -0.1) clip.classList.add('on');
  };
  el.update({ peak: -90, rms: -90 });
  return el;
}

export function drawPeaks(g, peaks, sampleRate, offset, duration, x, y, w, h_, gain = 1, from = 0, to = w) {
  const blocksPerSec = sampleRate / 256, n = peaks.length / 2, mid = y + h_ / 2;
  g.beginPath();
  for (let px = Math.max(0, Math.floor(from)); px < Math.min(w, Math.ceil(to)); px++) {
    const a = Math.floor((offset + (px / w) * duration) * blocksPerSec), b = Math.max(a + 1, Math.floor((offset + ((px + 1) / w) * duration) * blocksPerSec));
    let mn = 0, mx = 0;
    for (let i = a; i < Math.min(n, b); i++) { if (peaks[i * 2] < mn) mn = peaks[i * 2]; if (peaks[i * 2 + 1] > mx) mx = peaks[i * 2 + 1]; }
    const top = mid - clamp(mx * gain, -1, 1) * (h_ / 2), bot = mid - clamp(mn * gain, -1, 1) * (h_ / 2);
    g.rect(x + px, top, 1, Math.max(1, bot - top));
  }
  g.fill();
}

export function canvas2d(c, w, h_) {
  const dpr = Math.min(2.5, window.devicePixelRatio || 1);
  if (c.width !== Math.round(w * dpr) || c.height !== Math.round(h_ * dpr)) { c.width = Math.round(w * dpr); c.height = Math.round(h_ * dpr); c.style.width = w + 'px'; c.style.height = h_ + 'px'; }
  const g = c.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0);
  return g;
}

export const scribble = (text, color, extra = {}) => h(extra.onclick ? 'button' : 'span', { class: 'scribble', style: `--tape:${color}`, type: extra.onclick ? 'button' : undefined, ...extra }, text);

export const empty = (title, text, ...actions) => h('div', { class: 'empty' }, h('h3', {}, title), h('p', {}, text), h('div', { class: 'row center' }, actions));
