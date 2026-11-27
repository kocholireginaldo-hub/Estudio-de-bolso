// Biblioteca de áudio: categorias, busca, favoritos, importação e envio para o projeto.
import { h, button, menu, toast, fail, task, sheet, select, field, promptDialog, confirmDialog, pickFiles, fmtTime, fmtBytes, empty, segmented } from './ui.js';
import { media } from './storage.js';
import { dropClipboard } from './edit.js';
import { store, addMediaToProject, saveNow, forgetHistory } from './store.js';
import { AUDIO_ACCEPT, download, safeName, share, canShare, encodeChannels } from './project-io.js';
import { playList, nowPlaying, miniPlayer } from './view-player.js';
import { channelsOf } from './jobs.js';

export const CATEGORIES = ['Músicas', 'Playbacks', 'Efeitos sonoros', 'Vinhetas', 'Gravações', 'Locuções', 'Samples', 'Fundos musicais', 'Arquivos importados'];
const filter = { text: '', category: 'Todas', fav: false, sort: 'recent' };

export async function exportMediaSheet(m) {
  const s = sheet('Exportar áudio');
  const go = (format) => task('Exportando…', async () => {
    let blob, name;
    if (format === 'orig') { blob = await media.blob(m.id); name = `${safeName(m.name)}.${(m.mime || '').includes('mp') ? 'mp3' : (m.mime || 'audio/wav').split('/')[1].replace(/^x-/, '')}`; }
    else {
      let buf = await media.buffer(m.id);
      if (format === 'mp3' && ![32000, 44100, 48000].includes(buf.sampleRate)) throw new Error('Taxa de amostragem incompatível com MP3; exporte em WAV.');
      blob = await encodeChannels(channelsOf(buf), buf.sampleRate, { format, bits: 24, kbps: 192 });
      name = `${safeName(m.name)}.${format}`;
    }
    s.body.append(h('div', { class: 'row' }, button(`Baixar ${name}`, () => download(blob, name), { icon: 'download', kind: 'primary' }), canShare(blob, name) ? button('Compartilhar', () => share(blob, name).catch(fail), { icon: 'share' }) : null));
  });
  s.body.append(h('div', { class: 'menu' }, button('WAV 24 bits', () => go('wav')), button('MP3 192 kbps', () => go('mp3')), m.kind === 'file' ? button('Arquivo original', () => go('orig')) : null));
}

export function mount(root, app) {
  let all = [];
  const list = h('div', { class: 'list library' });
  const search = h('input', { class: 'text', type: 'search', placeholder: 'Buscar por nome', value: filter.text, 'aria-label': 'Buscar áudios', oninput: () => { filter.text = search.value; paint(); } });

  async function load() { all = await media.list(); paint(); }
  function visible() {
    const q = filter.text.toLocaleLowerCase('pt-BR');
    const r = all.filter((m) => !m.incomplete && (filter.category === 'Todas' || m.category === filter.category) && (!filter.fav || m.favorite) && m.name.toLocaleLowerCase('pt-BR').includes(q));
    return filter.sort === 'name' ? r.sort((a, b) => a.name.localeCompare(b.name, 'pt-BR')) : filter.sort === 'size' ? r.sort((a, b) => b.size - a.size) : r.sort((a, b) => b.createdAt - a.createdAt);
  }
  function actions(m) {
    menu(m.name, [
      store.project ? ['Inserir no projeto (nova faixa)', 'plus', async () => { await addMediaToProject(m.id, { type: m.category === 'Playbacks' ? 'playback' : m.category === 'Locuções' ? 'locucao' : 'importado' }); toast('Inserido no multipista.'); }] : null,
      store.project ? ['Inserir no cursor, em uma faixa…', 'tracks', () => menu('Escolha a faixa', store.project.tracks.map((t) => [t.name, 'tracks', async () => { const { engine } = await import('./engine.js'); await addMediaToProject(m.id, { trackId: t.id, start: engine.position }); toast('Inserido.'); }]))] : null,
      ['Renomear', 'edit', async () => { const n = await promptDialog('Renomear áudio', m.name); if (n) { await media.update(m.id, { name: n }); load(); } }],
      ['Mudar categoria', 'library', () => menu('Categoria', CATEGORIES.map((c) => [c, c === m.category ? 'check' : 'library', async () => { await media.update(m.id, { category: c }); load(); }]))],
      ['Exportar ou compartilhar', 'share', () => exportMediaSheet(m)],
      ['Apagar', 'trash', async () => {
        await saveNow();
        const use = (await media.usage()).get(m.id);
        if (use) return toast(`Em uso por: ${[...use].slice(0, 3).join(', ')} (projeto atual ou versões guardadas). Remova o uso antes de apagar.`, 'warn');
        if (await confirmDialog(`Apagar “${m.name}” definitivamente? Esta ação não pode ser desfeita.`, { ok: 'Apagar áudio', danger: true })) { await media.remove(m.id); forgetHistory([m.id]); dropClipboard([m.id]); load(); }
      }, 'danger'],
    ]);
  }
  function paint() {
    const items = visible();
    list.replaceChildren(...(items.length ? items.map((m) => h('div', { class: 'item', 'aria-current': nowPlaying() === m.id ? 'true' : undefined },
      button('', () => playList(items, items.indexOf(m)).then(paint).catch(fail), { icon: 'play', title: `Ouvir ${m.name}`, kind: 'round' }),
      h('button', { type: 'button', class: 'main', onclick: () => actions(m) }, h('b', {}, m.name), h('small', {}, `${m.category} · ${fmtTime(m.duration, false)} · ${fmtBytes(m.size)}`)),
      button('', async () => { m.favorite = !m.favorite; await media.update(m.id, { favorite: m.favorite }); paint(); }, { icon: 'star', title: m.favorite ? 'Tirar dos favoritos' : 'Favoritar', kind: 'ghost fav', pressed: !!m.favorite }),
      button('', () => actions(m), { icon: 'more', title: `Opções de ${m.name}`, kind: 'ghost' })))
      : [empty(all.length ? 'Nada com esses filtros' : 'Biblioteca vazia', all.length ? 'Mude a categoria ou a busca.' : 'Importe músicas, playbacks e efeitos. Gravações e locuções aparecem aqui automaticamente.')]));
  }

  const importBtn = button('Importar áudios', async () => {
    const files = await pickFiles(AUDIO_ACCEPT);
    if (!files.length) return;
    const category = filter.category === 'Todas' ? 'Arquivos importados' : filter.category;
    await task('Importando…', async (step) => {
      let ok = 0;
      for (const f of files) { step(`Importando ${f.name}`); try { await media.importFile(f, { category }); ok++; } catch (e) { toast(`${f.name}: ${e.message}`, 'error'); } }
      if (ok) toast(`${ok} áudio(s) na biblioteca.`);
    });
    load();
  }, { icon: 'upload', kind: 'primary' });

  root.append(h('div', { class: 'page' }, h('h1', {}, 'Biblioteca'),
    h('div', { class: 'row wrap' }, importBtn, button('Abrir player', () => app.go('player'), { icon: 'player' })),
    search,
    h('div', { class: 'grid2' }, field('Categoria', select([['Todas', 'Todas'], ...CATEGORIES.map((c) => [c, c])], filter.category, (v) => { filter.category = v; paint(); }, 'Categoria')),
      field('Ordem', select([['recent', 'Mais recentes'], ['name', 'Nome'], ['size', 'Tamanho']], filter.sort, (v) => { filter.sort = v; paint(); }, 'Ordem'))),
    segmented([[false, 'Todos'], [true, 'Favoritos']], filter.fav, (v) => { filter.fav = v; paint(); }, 'Favoritos'),
    list), miniPlayer(() => paint()));
  load().catch(fail);
  return { change(d) { if (d.kind === 'structure') load(); } };
}
