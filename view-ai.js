// IA Sonoplasta: três níveis de autonomia, comparação antes/depois e histórico reversível.
import { h, button, toast, fail, task, select, field, segmented, toggle, confirmDialog, fmtDb, empty } from './ui.js';
import { store, trackById } from './store.js';
import { settings, saveSettings, secrets } from './prefs.js';
import { engine } from './engine.js';
import { EFFECTS } from './effects.js';
import { PROFILES } from './ai-core.js';
import * as ai from './ai.js';

const session = { profile: 'musica', direct: false, match: true, result: null, projectId: null };
const num = (v) => (typeof v === 'number' ? v.toLocaleString('pt-BR', { maximumFractionDigits: 2 }) : String(v));

export function describe(a, p = store.project) {
  const name = a.track === 'master' ? 'Master' : trackById(a.track, p)?.name || 'Faixa removida';
  if (a.type === 'set_volume') return [name, `volume em ${fmtDb(a.value)}`];
  if (a.type === 'set_gain') return [name, `ganho de entrada em ${fmtDb(a.value)}`];
  if (a.type === 'set_pan') return [name, Math.abs(a.value) < 0.01 ? 'panorama no centro' : `panorama ${Math.round(Math.abs(a.value) * 100)}% à ${a.value < 0 ? 'esquerda' : 'direita'}`];
  if (a.type === 'set_send') return [name, `envio de ${a.send} em ${fmtDb(a.value)}`];
  const spec = Object.fromEntries(EFFECTS[a.effect].params.map((q) => [q.k, q]));
  const parts = Object.entries(a.params).filter(([k]) => !/On$|Slope$/.test(k)).map(([k, v]) => {
    const q = spec[k], shown = q.type === 'select' ? q.options.find((o) => String(o[0]) === String(v))?.[1] : q.type === 'bool' ? (v ? 'sim' : 'não') : q.unit === '%' ? `${Math.round(v * 100)}%` : `${num(v)}${q.unit ? ' ' + q.unit : ''}`;
    return `${q.label.toLowerCase()} ${shown}`;
  });
  return [name, `${EFFECTS[a.effect].name}: ${parts.join(', ')}`];
}

const metrics = (before, after) => {
  const rows = [['Loudness', 'lufs', 'LUFS'], ['Pico real', 'truePeakDb', 'dBTP'], ['RMS', 'rmsDb', 'dBFS'], ['Pico sobre RMS', 'crestDb', 'dB']];
  const v = (r, k) => (r && r[k] > -119 ? r[k].toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 }) : '—');
  return h('table', { class: 'metrics' }, h('thead', {}, h('tr', {}, h('th', {}, 'Medida'), h('th', {}, 'Antes'), after ? h('th', {}, 'Depois') : null)),
    h('tbody', {}, rows.map(([label, k, unit]) => h('tr', {}, h('th', {}, `${label} (${unit})`), h('td', {}, v(before, k)), after ? h('td', {}, v(after, k)) : null))));
};

export function mount(root, app) {
  if (session.projectId !== store.project.id) { session.result = null; session.projectId = store.project.id; }
  const body = h('div', { class: 'stack' }), history = h('div', { class: 'list' });
  let source = null;
  const stopAudio = () => { try { source?.src.stop(); } catch { /* já parado */ } source = null; };

  async function listen(which, btnRow) {
    const r = session.result;
    if (source?.which === which) { stopAudio(); return paintAB(btnRow); }
    stopAudio(); engine.pause();
    const ctx = await engine.ensure(), src = ctx.createBufferSource(), g = ctx.createGain();
    const pos = 0;
    src.buffer = which === 'a' ? r.analysis.mixBuffer : r.preview.buffer;
    // comparação justa: o "depois" toca no mesmo volume percebido do "antes"
    if (which === 'b' && session.match && r.preview.report.lufs > -70 && r.analysis.mix.lufs > -70) g.gain.value = Math.min(1, Math.pow(10, (r.analysis.mix.lufs - r.preview.report.lufs) / 20));
    src.connect(g); g.connect(ctx.destination); src.start(0, pos);
    source = { src, which };
    src.onended = () => { if (source?.src === src) { source = null; paintAB(btnRow); } };
    paintAB(btnRow);
  }
  function paintAB(row) {
    row.replaceChildren(
      button(source?.which === 'a' ? 'Parar' : 'Ouvir antes', () => listen('a', row).catch(fail), { icon: source?.which === 'a' ? 'stop' : 'play', pressed: source?.which === 'a' }),
      button(source?.which === 'b' ? 'Parar' : 'Ouvir depois', () => listen('b', row).catch(fail), { icon: source?.which === 'b' ? 'stop' : 'play', pressed: source?.which === 'b', kind: 'primary' }));
  }

  async function run() {
    stopAudio(); engine.pause();
    const level = settings.aiLevel, profile = session.profile;
    const snapshot = store.project;
    await task('Analisando…', async (step) => {
      const result = await ai.propose(structuredClone(snapshot), profile, settings.aiProvider, step);
      result.level = level; result.stamp = store.project.updatedAt; result.selected = new Set(result.actions.map((_, i) => i));
      session.result = result;
      if (level === 'expert' && result.actions.length) {
        result.preview = await ai.preview(structuredClone(snapshot), result.actions, profile, step);
        if (session.direct) await applyNow(step);
      }
      paint();
    });
  }

  async function applyNow() {
    const r = session.result;
    if (store.project.id !== session.projectId) throw new Error('O projeto mudou. Analise novamente.');
    const actions = r.level === 'expert' ? r.preview.actions : r.actions.filter((_, i) => r.selected.has(i));
    if (!actions.length) throw new Error('Selecione pelo menos uma sugestão.');
    let after = r.preview?.report;
    if (r.level !== 'expert') after = null;
    const entry = await ai.applyToProject({ actions, profileId: r.profileId, source: r.source, level: r.level, before: r.analysis.mix, after });
    r.applied = entry.id;
    toast('Ajustes aplicados. As gravações originais não foram alteradas.');
    paint(); paintHistory();
  }

  async function guardStale() {
    if (store.project.updatedAt === session.result.stamp) return true;
    return confirmDialog('A mixagem mudou depois da análise. Aplicar mesmo assim pode substituir ajustes que você acabou de fazer.', { ok: 'Aplicar mesmo assim' });
  }

  function paint() {
    stopAudio();
    const level = settings.aiLevel, r = session.result;
    if (level === 'off') return body.replaceChildren(h('p', { class: 'hint' }, 'A IA está desativada: nada é analisado nem alterado automaticamente. Gravação, edição e mixagem funcionam normalmente.'));
    const needsKey = settings.aiProvider === 'gemini' && !secrets.get('gemini') && !settings.geminiProxy;
    const controls = [
      field('Objetivo', select(Object.entries(PROFILES).map(([k, v]) => [k, v.name]), session.profile, (v) => (session.profile = v), 'Objetivo')),
      field('Quem propõe', select([['local', 'Regras locais (sem internet)'], ['gemini', 'Google Gemini']], settings.aiProvider, async (v) => { await saveSettings({ aiProvider: v }); paint(); }, 'Quem propõe'),
        settings.aiProvider === 'gemini' ? `Enviados: medidas numéricas, nomes e ajustes das faixas${settings.aiSendAudio ? ' e um trecho de até 20 s da mixagem' : ' (nenhum áudio)'}.` : 'A análise e as decisões acontecem inteiramente no aparelho.'),
      needsKey ? h('div', { class: 'notice' }, h('p', {}, 'Sem chave do Gemini, a análise usará as regras locais.'), button('Configurar o Gemini', () => app.go('ajustes/ia'), { icon: 'settings' })) : null,
      level === 'expert' ? toggle('Aplicar direto, sem aprovar a prévia', session.direct, (v) => { session.direct = v; paint(); }, 'Uma versão do projeto é guardada antes. Você pode reverter com um toque.') : null,
      h('div', { class: 'sticky-action' }, button(level === 'expert' ? (session.direct ? 'Analisar e aplicar' : 'Preparar prévia') : 'Analisar e sugerir', () => run(), { icon: 'ai', kind: 'primary big' })),
    ];
    if (!r || r.level !== level) return body.replaceChildren(...controls.filter(Boolean));

    const ab = h('div', { class: 'row center' });
    const list = h('ul', { class: 'actions' }, r.actions.map((a, i) => {
      const [name, what] = describe(a);
      const check = level === 'assistente' && !r.applied ? h('input', { type: 'checkbox', checked: r.selected.has(i), onchange: (e) => { e.target.checked ? r.selected.add(i) : r.selected.delete(i); r.preview = null; ab.replaceChildren(); } }) : null;
      return h('li', {}, h('label', {}, check, h('span', {}, h('b', {}, name), ' ', what, a.reason ? h('small', {}, a.reason) : null)));
    }));
    const out = [
      h('h2', {}, r.source === 'gemini' ? 'Proposta do Gemini' : 'Proposta das regras locais'),
      r.warning ? h('p', { class: 'hint warn', role: 'status' }, r.warning) : null,
      r.summary ? h('p', {}, r.summary) : null,
      metrics(r.analysis.mix, r.preview?.report),
      r.notes.length ? h('ul', { class: 'notes' }, r.notes.map((n) => h('li', {}, n))) : null,
      r.rejected.length ? h('p', { class: 'hint warn' }, `${r.rejected.length} ação(ões) recusada(s) pela validação: ${[...new Set(r.rejected.map((x) => x.why))].join(' ')}`) : null,
      r.preview ? ab : null,
      r.preview ? toggle('Comparar no mesmo volume', session.match, (v) => { session.match = v; stopAudio(); paintAB(ab); }) : null,
      r.actions.length ? list : empty('Nada a ajustar', 'A análise não encontrou mudanças necessárias.'),
      r.applied ? h('p', { class: 'ok', role: 'status' }, 'Aplicado ao projeto.') : r.actions.length ? h('div', { class: 'row wrap' },
        button(level === 'expert' ? 'Aprovar e aplicar' : 'Aplicar selecionadas', async () => { if (await guardStale()) task('Aplicando…', applyNow); }, { icon: 'check', kind: 'primary' }),
        level === 'assistente' ? button('Ouvir como ficaria', () => task('Gerando a prévia…', async (step) => { const chosen = r.actions.filter((_, i) => r.selected.has(i)); if (!chosen.length) throw new Error('Selecione pelo menos uma sugestão.'); r.preview = await ai.preview(structuredClone(store.project), chosen, r.profileId, step); r.actions = r.actions.map((a) => r.preview.actions.find((b) => b.track === a.track && b.type === a.type && b.effect === a.effect && b.send === a.send) || a); paint(); }), { icon: 'headphones' }) : null,
        button('Descartar', () => { session.result = null; paint(); }, { icon: 'close' })) : null,
    ];
    body.replaceChildren(...[...controls, ...out].filter(Boolean));
    if (r.preview) paintAB(ab);
  }

  function paintHistory() {
    const entries = [...store.project.aiHistory].reverse();
    history.replaceChildren(...(entries.length ? entries.map((e) => h('div', { class: 'item' },
      h('div', {}, h('b', {}, `${PROFILES[e.profile]?.name || e.profile}${e.reverted ? ' (revertido)' : ''}`),
        h('small', {}, `${new Date(e.at).toLocaleString('pt-BR')} · ${e.source === 'gemini' ? 'Gemini' : 'regras locais'} · ${e.actions.length} ajustes${e.before && e.after ? ` · ${num(e.before.lufs)} → ${num(e.after.lufs)} LUFS` : ''}`)),
      e.reverted ? null : button('Reverter', async () => {
        if (!(await confirmDialog('A mesa voltará ao estado anterior a estes ajustes. Mudanças de mixagem feitas depois deles também voltam (Desfazer recupera).', { ok: 'Reverter' }))) return;
        try { ai.revert(e.id); session.result = null; toast('Mixagem anterior restaurada.'); paint(); paintHistory(); } catch (x) { fail(x); }
      }, { icon: 'undo' }))) : [h('p', { class: 'hint' }, 'Os ajustes aplicados ficam registrados aqui para consulta e reversão.')]));
  }

  const hints = { off: 'Nenhuma ação automática.', assistente: 'Analisa e sugere. Você escolhe o que aplicar.', expert: 'Decide os ajustes sozinha, com prévia para aprovar ou aplicação direta.' };
  const levelHint = h('p', { class: 'hint' }, hints[settings.aiLevel]);
  root.append(h('div', { class: 'page ai' }, h('h1', {}, 'IA Sonoplasta'),
    segmented([['off', 'Desativada'], ['assistente', 'Assistente'], ['expert', 'Expert']], settings.aiLevel, async (v) => { await saveSettings({ aiLevel: v }); levelHint.textContent = hints[v]; session.result = null; paint(); }, 'Nível da IA'),
    levelHint, body, h('h2', {}, 'Histórico'), history));
  paint(); paintHistory();
  return { change(d) { if (d.kind === 'history') paintHistory(); }, transport() { if (engine.state === 'playing' && source) { stopAudio(); paint(); } }, destroy: stopAudio };
}
