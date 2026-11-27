// Início (painel) e Meus Projetos.
import { h, icon, button, toast, fail, task, sheet, menu, confirmDialog, promptDialog, pickFiles, fmtTime, fmtBytes, scribble, empty } from './ui.js';
import { store, createProject, openProject, saveNow, setProject, projectDuration, commit, restoreVersion, addTrack } from './store.js';
import { projects, media, storageEstimate, uid } from './storage.js';
import { importProject, exportProject, exportStems, mixdown, download, share, canShare, safeName, importAudioToProject, AUDIO_ACCEPT } from './project-io.js';
import { settings, saveSettings } from './prefs.js';

const date = (t) => new Date(t).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });

export async function newProjectFlow(app) {
  const name = await promptDialog('Nome do novo projeto', `Projeto ${new Date().toLocaleDateString('pt-BR')}`, { ok: 'Criar projeto' });
  if (name === null) return;
  await createProject(name || 'Projeto sem nome');
  app.go('pistas');
}

async function openStudioFile(app) {
  const [f] = await pickFiles('.studio,.zip,application/zip', false);
  if (!f) return;
  await task('Abrindo projeto…', async (step) => { const p = await importProject(f, step); toast(`Projeto “${p.name}” restaurado.`); app.go('pistas'); });
}

/** Folha de exportação: mixagem final, projeto editável e stems. */
export function exportSheet() {
  if (!store.project) return;
  const s = sheet('Salvar e exportar');
  const state = { format: settings.exportFormat, bits: settings.wavBits, kbps: settings.mp3Kbps, sampleRate: settings.exportRate, normalize: settings.exportNormalize };
  const result = h('div', { class: 'export-result', 'aria-live': 'polite' });
  const options = h('div', { class: 'grid2' });
  const sel = (label, list, key) => {
    const el = h('select', { class: 'select', 'data-key': key, onchange: () => { state[key] = typeof list[0][0] === 'number' ? Number(el.value) : el.value; paint(); } }, list.map(([v, l]) => h('option', { value: v }, l)));
    el.value = state[key];
    return h('label', { class: 'field' }, h('span', {}, label), el);
  };
  const paint = () => options.replaceChildren(
    sel('Formato', [['wav', 'WAV (sem perdas)'], ['mp3', 'MP3']], 'format'),
    state.format === 'wav' ? sel('Profundidade', [[16, '16 bits'], [24, '24 bits'], [32, '32 bits float']], 'bits') : sel('Qualidade', [[128, '128 kbps'], [160, '160 kbps'], [192, '192 kbps'], [256, '256 kbps'], [320, '320 kbps']], 'kbps'),
    sel('Taxa de amostragem', state.format === 'mp3' ? [[44100, '44,1 kHz'], [48000, '48 kHz']] : [[44100, '44,1 kHz'], [48000, '48 kHz'], [96000, '96 kHz']], 'sampleRate'),
    sel('Volume final', [['off', 'Como está na mesa'], ['peak', 'Pico em −1 dB'], ['lufs-14', '−14 LUFS (streaming)'], ['lufs-16', '−16 LUFS (podcast)'], ['lufs-23', '−23 LUFS (TV, R128)']], 'normalize'));
  paint();
  const deliver = (blob, name, note) => {
    result.replaceChildren(h('p', {}, h('b', {}, name), ` — ${fmtBytes(blob.size)}`), note ? h('p', { class: 'hint' }, note) : '',
      h('div', { class: 'row' }, button('Baixar arquivo', () => download(blob, name), { icon: 'download', kind: 'primary' }), canShare(blob, name) ? button('Compartilhar', () => share(blob, name).catch(fail), { icon: 'share' }) : null));
    result.scrollIntoView({ block: 'nearest' });
  };
  s.body.append(
    h('h3', {}, 'Arquivo final'), options,
    button('Exportar mixagem', () => task('Exportando…', async (step) => {
      await saveSettings({ exportFormat: state.format, wavBits: state.bits, mp3Kbps: state.kbps, exportRate: state.sampleRate, exportNormalize: state.normalize });
      const r = await mixdown(store.project, state, step);
      const rep = r.report;
      const note = `Pico real ${rep.truePeakDb} dBTP, loudness ${rep.lufs <= -119 ? '—' : rep.lufs + ' LUFS'}.` + (r.norm.limited ? ' O alvo não foi alcançado sem ultrapassar −1 dBTP; use um limiter no Master para chegar mais alto.' : '') + (rep.clipEvents && state.bits !== 32 ? ' Atenção: há clipping; reduza o Master.' : '');
      deliver(r.blob, r.name, note);
      if (!(await media.list()).some((m) => m.name === `${store.project.name} (mixagem)`)) await media.createPcm({ name: `${store.project.name} (mixagem)`, channels: r.channels, sampleRate: r.sampleRate, category: 'Músicas', origin: 'render' });
    }), { icon: 'download', kind: 'primary' }),
    h('h3', {}, 'Projeto multipista editável'),
    h('p', { class: 'hint' }, 'Um arquivo .studio com todas as faixas, áudios originais, cortes e processamento. Guarde uma cópia fora do aparelho.'),
    h('div', { class: 'row wrap' },
      button('Gerar .studio', () => task('Empacotando…', async (step) => deliver(await exportProject(store.project, step), `${safeName(store.project.name)}.studio`)), { icon: 'save' }),
      button('Faixas separadas (stems)', () => task('Renderizando stems…', async (step) => deliver(await exportStems(store.project, state, step), `${safeName(store.project.name)}-stems.zip`, 'Um WAV por faixa, com efeitos e fader aplicados, sem o processamento do Master.')), { icon: 'tracks' })),
    result);
}

function versionsSheet(app) {
  const s = sheet('Versões do projeto');
  const list = h('div', { class: 'list' });
  const paint = async () => {
    const v = await projects.versions(store.project.id);
    list.replaceChildren(...(v.length ? v.map((x) => h('div', { class: 'item' }, h('div', {}, h('b', {}, x.label), h('small', {}, `${date(x.at)} · ${x.data.tracks.length} faixas`)),
      button('Restaurar', async () => { await restoreVersion(x); toast('Versão restaurada. Use desfazer para voltar.'); s.close(); app.refresh(); }),
      button('', async () => { await projects.removeVersion(x.id); paint(); }, { icon: 'trash', title: 'Apagar versão', kind: 'ghost' }))) : [h('p', { class: 'hint' }, 'Ainda não há versões. Elas são criadas a cada 5 minutos de trabalho ou quando você pedir.')]));
  };
  s.body.append(button('Guardar versão agora', async () => { const n = await promptDialog('Nome da versão', 'Antes das mudanças'); if (n === null) return; await saveNow(); await projects.addVersion(store.project, n || 'Versão manual'); paint(); }, { icon: 'save', kind: 'primary' }), list);
  paint().catch(fail);
}

function projectMenu(app, p, repaint) {
  menu(p.name, [
    ['Abrir', 'projects', async () => { await openProject(p.id); app.go('pistas'); }],
    ['Renomear', 'edit', async () => {
      const n = await promptDialog('Renomear projeto', p.name);
      if (!n) return;
      if (store.project?.id === p.id) commit('Renomear projeto', (x) => (x.name = n));
      else await projects.save({ ...(await projects.get(p.id)), name: n, updatedAt: Date.now() });
      await saveNow(); repaint(); app.refresh();
    }],
    ['Duplicar', 'copy', async () => { await saveNow(); const src = await projects.get(p.id); await projects.save({ ...structuredClone(src), id: uid('p'), name: src.name + ' (cópia)', createdAt: Date.now(), updatedAt: Date.now() }); repaint(); }],
    ['Gerar arquivo .studio', 'download', () => task('Empacotando…', async (step) => download(await exportProject(await projects.get(p.id), step), `${safeName(p.name)}.studio`))],
    ['Apagar projeto', 'trash', async () => {
      if (!(await confirmDialog(`Apagar “${p.name}” e suas versões? Os áudios continuam na Biblioteca.`, { ok: 'Apagar projeto', danger: true }))) return;
      if (store.project?.id === p.id) { await saveNow(); setProject(null); }
      await projects.remove(p.id); repaint(); app.refresh();
    }, 'danger'],
  ]);
}

function projectList(app, limit) {
  const el = h('div', { class: 'list projects' });
  const repaint = async () => {
    const all = await projects.list();
    const items = all.slice(0, limit || all.length);
    el.replaceChildren(...(items.length ? items.map((p) => h('div', { class: 'item project', 'aria-current': p.id === store.project?.id ? 'true' : undefined },
      h('button', { type: 'button', class: 'main', onclick: async () => { try { await openProject(p.id); app.go('pistas'); } catch (e) { fail(e); } } },
        h('span', { class: 'strips' }, (p.tracks.length ? p.tracks.slice(0, 10) : [{ color: '#414c5c' }]).map((t) => h('i', { style: `--tape:${t.color}` }))),
        h('b', {}, p.name), h('small', {}, `${p.tracks.length} ${p.tracks.length === 1 ? 'faixa' : 'faixas'} · ${fmtTime(projectDuration(p), false)} · ${date(p.updatedAt)}`)),
      button('', () => projectMenu(app, p, repaint), { icon: 'more', title: `Opções de ${p.name}`, kind: 'ghost' }))) :
      [empty('Nenhum projeto ainda', 'Crie o primeiro para gravar, ou abra um arquivo .studio salvo antes.')]));
  };
  repaint().catch(fail);
  return el;
}

export function mountHome(root, app) {
  const p = store.project;
  const space = h('p', { class: 'hint' });
  storageEstimate().then((s) => { if (s.quota) space.textContent = `${fmtBytes(s.free)} livres para o estúdio${s.persisted ? ', com armazenamento protegido' : '. Exporte cópias: o navegador pode limpar dados se faltar espaço'}.`; });
  const quick = (label, ic, fn) => h('button', { type: 'button', class: 'quick', onclick: () => Promise.resolve(fn()).catch(fail) }, icon(ic), h('span', {}, label));
  const needProject = (fn) => async () => { if (!store.project) await createProject('Meu primeiro projeto'); return fn(); };
  root.append(h('div', { class: 'page' },
    h('section', { class: 'desk' },
      h('h1', {}, 'Estúdio de Bolso'),
      p ? h('div', { class: 'now' },
        h('p', {}, 'Em produção'), h('h2', {}, p.name),
        h('div', { class: 'tape-row' }, p.tracks.slice(0, 8).map((t) => scribble(t.name, t.color))),
        h('div', { class: 'row wrap' }, button('Continuar gravando', () => app.go('pistas'), { icon: 'tracks', kind: 'primary' }), button('Exportar', exportSheet, { icon: 'download' }), button('Versões', () => versionsSheet(app), { icon: 'undo' })))
        : h('div', { class: 'now' }, h('p', {}, 'Grave voz e instrumentos, monte a mixagem e exporte, tudo no aparelho.')),
      h('div', { class: 'row wrap' }, button('Novo projeto', () => newProjectFlow(app), { icon: 'plus', kind: p ? '' : 'primary' }), button('Importar projeto', () => openStudioFile(app), { icon: 'upload' }),
        app.installPrompt ? button('Instalar no aparelho', async () => { await app.installPrompt.prompt(); app.installPrompt = null; app.refresh(); }, { icon: 'download' }) : null)),
    h('h2', {}, 'Começar a produzir'),
    h('div', { class: 'quick-grid' },
      quick('Gravar voz', 'mic', needProject(() => { if (!store.project.tracks.some((t) => t.armed)) { const t = addTrack('voz'); commit('Armar faixa', () => (t.armed = true)); } app.go('pistas'); })),
      quick('Tocar playback e gravar', 'headphones', needProject(async () => { const files = await pickFiles(AUDIO_ACCEPT, false); if (!files.length) return; await task('Importando…', async (step) => { const r = await importAudioToProject(files, step); r.errors.forEach((e) => toast(e, 'error')); }); const t = addTrack('voz'); commit('Armar faixa', () => (t.armed = true)); app.go('pistas'); })),
      quick('Criar locução', 'voice', needProject(() => app.go('voz'))),
      quick('Montar batida', 'beat', needProject(() => app.go('beats'))),
      quick('Tocar instrumentos', 'piano', needProject(() => app.go('instrumentos'))),
      quick('Mixar com a IA', 'ai', needProject(() => app.go('sonoplasta')))),
    h('h2', {}, 'Projetos recentes'), projectList(app, 4), space));
  return { change(d) { if (d.kind === 'history') app.refresh(); } };
}

export function mountProjects(root, app) {
  let list = projectList(app);
  root.append(h('div', { class: 'page' }, h('h1', {}, 'Meus projetos'),
    h('div', { class: 'row wrap' }, button('Novo projeto', () => newProjectFlow(app), { icon: 'plus', kind: 'primary' }), button('Importar projeto', () => openStudioFile(app), { icon: 'upload' }),
      store.project ? button('Exportar', exportSheet, { icon: 'download' }) : null, store.project ? button('Versões', () => versionsSheet(app), { icon: 'undo' }) : null),
    list));
  return {};
}
