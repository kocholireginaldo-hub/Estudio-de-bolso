// Configurações: aparelho, áudio, armazenamento, exportação, serviços externos e diagnóstico.
import { h, button, toast, fail, task, select, field, toggle, slider, confirmDialog, promptDialog, fmtBytes, sheet } from './ui.js';
import { settings, saveSettings, secrets } from './prefs.js';
import { engine } from './engine.js';
import { recorder } from './recorder.js';
import { media, storageEstimate, db } from './storage.js';
import { dropClipboard } from './edit.js';
import { saveNow, forgetHistory } from './store.js';
import { usage, listModels, DEFAULT_MODEL } from './ai.js';
import { PROVIDERS } from './tts.js';

const set = (k) => (v) => saveSettings({ [k]: v }).catch(fail);
const row = (...c) => h('div', { class: 'row wrap' }, c);

export function mount(root, app) {
  const page = h('div', { class: 'page settings' }, h('h1', {}, 'Configurações'));
  root.append(page);
  const section = (id, title, ...children) => { const s = h('section', { id: `cfg-${id}` }, h('h2', {}, title), children); page.append(s); return s; };
  let alive = true;

  /* ---------- Interface ---------- */
  section('ui', 'Interface',
    toggle('Mesa compacta', settings.compactMixer, set('compactMixer'), 'Canais mais estreitos, para ver mais de uma vez.'),
    toggle('Reduzir animações', settings.reduceMotion, set('reduceMotion')),
    toggle('Vibrar ao tocar controles', settings.haptics, async (v) => { await saveSettings({ haptics: v }); document.documentElement.classList.toggle('nohaptics', !v); }));

  /* ---------- Áudio ---------- */
  const devices = h('div', { class: 'stack' }), info = h('dl', { class: 'info' });
  const restart = async (k, v) => {
    if (recorder.state !== 'idle') return toast('Pare a gravação antes de mudar o áudio.', 'warn');
    await saveSettings({ [k]: v }); recorder.closeInput(); await engine.reset(); await engine.ensure(); paintInfo();
  };
  function paintInfo() {
    const i = engine.info();
    const ms = (s) => `${Math.round(s * 1000)} ms`;
    info.replaceChildren(...[['Taxa em uso', i ? `${i.sampleRate} Hz` : 'o motor ainda não foi iniciado'], ['Latência de processamento (buffer)', i ? ms(i.baseLatency) : '—'], ['Latência de saída informada', i?.outputLatency ? ms(i.outputLatency) : 'não informada'], ['Atraso dos efeitos', i ? ms(i.effectLatency) : '—'], ['Canais de entrada abertos', recorder.input ? String(recorder.input.channels ?? '—') : 'entrada fechada']].flatMap(([a, b]) => [h('dt', {}, a), h('dd', {}, b)]));
  }
  async function paintDevices() {
    const { inputs, outputs } = await recorder.devices();
    if (!alive) return;
    const named = (list, word) => [['', `${word} padrão do sistema`], ...list.filter((d) => d.deviceId && d.deviceId !== 'default').map((d, i) => [d.deviceId, d.label || `${word} ${i + 1}`])];
    const canOut = typeof AudioContext.prototype.setSinkId === 'function';
    devices.replaceChildren(
      field('Entrada (microfone ou interface)', select(named(inputs, 'Entrada'), settings.inputId, (v) => restart('inputId', v).catch(fail), 'Entrada')),
      canOut ? field('Saída', select(named(outputs, 'Saída'), settings.outputId, (v) => restart('outputId', v).catch(fail), 'Saída')) : h('p', { class: 'hint' }, 'Este navegador não permite escolher a saída: o Android envia o som para o fone, Bluetooth ou alto-falante ativo.'),
      row(button('Testar entrada e ver nomes', () => task('Abrindo o microfone…', async () => { const i = await recorder.openInput(); const n = i.channels ?? 1; toast(`Entrada pronta: ${n} canal(is).`); await paintDevices(); paintInfo(); if (!settings.keepInputOpen) recorder.closeInput(); }), { icon: 'mic' }),
        button('Testar saída', () => task('Tocando…', async () => { const c = await engine.ensure(); for (let i = 0; i < 4; i++) engine.tickSound(c.currentTime + 0.1 + i * 0.3, i === 0); }), { icon: 'headphones' })));
  }
  section('audio', 'Áudio', devices,
    h('div', { class: 'grid2' },
      field('Taxa de amostragem', select([[0, 'Automática (recomendada)'], [44100, '44,1 kHz'], [48000, '48 kHz'], [96000, '96 kHz']], settings.sampleRate, (v) => restart('sampleRate', v).catch(fail), 'Taxa de amostragem')),
      field('Buffer / latência', select([['interactive', 'Menor latência'], ['balanced', 'Equilibrado'], ['playback', 'Mais estável']], settings.latencyHint, (v) => restart('latencyHint', v).catch(fail), 'Latência'), 'O navegador decide o tamanho exato do buffer.')),
    info);

  /* ---------- Monitoramento e gravação ---------- */
  const latencyText = h('p', {});
  const paintLatency = () => (latencyText.textContent = settings.measuredLatency !== null ? `Latência medida de ida e volta: ${Math.round(settings.measuredLatency * 1000)} ms. As gravações são alinhadas com esse valor.` : 'Latência não calibrada: o alinhamento usa o valor informado pelo navegador, que costuma ser impreciso no Android.');
  section('rec', 'Gravação e monitoramento',
    toggle('Monitorar a entrada nos fones', settings.monitor, set('monitor'), 'Use fones para evitar microfonia. No navegador há um atraso perceptível; se o aparelho ou a interface tiver monitoramento direto, prefira-o.'),
    toggle('Monitorar com os efeitos da faixa', settings.monitorFx, set('monitorFx')),
    slider({ label: 'Volume do monitor', min: -40, max: 6, step: 1, unit: 'dB', def: -6 }, settings.monitorDb, (v) => { set('monitorDb')(v); recorder.setMonitorLevel(v); }),
    slider({ label: 'Volume do playback', min: -40, max: 0, step: 1, unit: 'dB', def: 0 }, settings.playbackDb, (v) => { set('playbackDb')(v); if (recorder.state !== 'idle' && engine.playbackLevel) engine.playbackLevel.gain.value = Math.pow(10, v / 20); }),
    toggle('Manter o microfone aberto', settings.keepInputOpen, (v) => { set('keepInputOpen')(v); if (!v && recorder.state === 'idle') recorder.closeInput(); }, 'Inicia a gravação mais rápido; o indicador de microfone fica aceso.'),
    h('div', { class: 'grid2' },
      field('Contagem inicial', select([[0, 'Sem contagem'], [1, '1 compasso'], [2, '2 compassos']], settings.countInBars, set('countInBars'), 'Contagem')),
      field('Pré-rolagem do punch', select([[0, 'Nenhuma'], [1, '1 s'], [2, '2 s'], [4, '4 s'], [8, '8 s']], settings.preRoll, set('preRoll'), 'Pré-rolagem'))),
    latencyText,
    row(button('Calibrar latência', async () => {
      if (!(await confirmDialog('Tire os fones, aumente o volume e deixe o ambiente em silêncio. Um chiado curto será tocado e captado pelo microfone.', { ok: 'Medir agora', title: 'Calibrar latência' }))) return;
      task('Medindo…', async () => { const r = await recorder.calibrate(); await saveSettings({ measuredLatency: r.seconds }); paintLatency(); toast(`Medido: ${Math.round(r.seconds * 1000)} ms.`); });
    }, { icon: 'metronome' }), button('Esquecer medida', async () => { await saveSettings({ measuredLatency: null }); paintLatency(); })),
    slider({ label: 'Ajuste manual', min: -200, max: 400, step: 1, unit: 'ms', def: 0 }, settings.latencyOffsetMs, set('latencyOffsetMs')));
  paintLatency();

  /* ---------- Armazenamento ---------- */
  const store_ = h('div', { class: 'stack' });
  async function paintStorage() {
    await saveNow(); // o uso é contado nos projetos já gravados
    const [e, list, used] = await Promise.all([storageEstimate(), media.list(), media.usage()]);
    if (!alive) return;
    const unused = list.filter((m) => !used.has(m.id) && !(m.incomplete && recorder.state !== 'idle'));
    const total = list.reduce((s, m) => s + m.size, 0);
    store_.replaceChildren(
      h('progress', { max: e.quota || 1, value: e.usage, 'aria-label': 'Espaço usado' }),
      h('p', {}, `${fmtBytes(e.usage)} usados de ${fmtBytes(e.quota)} disponíveis para o app. ${list.length} áudios (${fmtBytes(total)}).`),
      e.free < 200 * 1048576 && e.quota ? h('p', { class: 'hint warn' }, 'Pouco espaço: exporte projetos antigos antes de gravar.') : null,
      h('p', {}, e.persisted ? 'Armazenamento protegido: o navegador não apagará os dados por falta de espaço.' : 'Armazenamento não protegido: o navegador pode apagar dados se o aparelho ficar sem espaço. Exporte cópias .studio dos projetos importantes.'),
      row(e.persisted ? null : button('Pedir proteção', async () => { const ok = await navigator.storage?.persist?.(); toast(ok ? 'Armazenamento protegido.' : 'O navegador não concedeu a proteção agora. Instalar o app costuma ajudar.', ok ? 'info' : 'warn'); paintStorage(); }, { icon: 'save' }),
        button(`Rever áudios sem uso (${unused.length})`, () => {
          if (!unused.length) return toast('Todos os áudios estão em uso.');
          const s = sheet('Áudios sem uso em projetos'), chosen = new Set();
          s.body.append(h('p', { class: 'hint' }, 'Não aparecem em nenhum projeto nem versão guardada. A biblioteca pode conter músicas que você quer manter: marque só o que deseja apagar.'),
            h('ul', { class: 'actions' }, unused.map((m) => h('li', {}, h('label', {}, h('input', { type: 'checkbox', onchange: (ev) => (ev.target.checked ? chosen.add(m.id) : chosen.delete(m.id)) }), h('span', {}, h('b', {}, m.name), h('small', {}, `${m.category} · ${fmtBytes(m.size)}`)))))),
            button('Apagar marcados', async () => { if (!chosen.size) return toast('Marque ao menos um áudio.'); if (!(await confirmDialog(`Apagar ${chosen.size} áudio(s) definitivamente?`, { ok: 'Apagar', danger: true }))) return; for (const id of chosen) await media.remove(id); forgetHistory([...chosen]); dropClipboard([...chosen]); s.close(); toast('Áudios apagados.'); paintStorage(); }, { kind: 'danger', icon: 'trash' }));
        }, { icon: 'trash' })));
  }
  section('storage', 'Armazenamento', store_);

  /* ---------- Exportação ---------- */
  section('export', 'Exportação',
    h('div', { class: 'grid2' },
      field('Formato', select([['wav', 'WAV'], ['mp3', 'MP3']], settings.exportFormat, set('exportFormat'), 'Formato')),
      field('Taxa de amostragem', select([[44100, '44,1 kHz'], [48000, '48 kHz']], settings.exportRate, set('exportRate'), 'Taxa de exportação')),
      field('WAV: bits', select([[16, '16 bits'], [24, '24 bits'], [32, '32 bits float']], settings.wavBits, set('wavBits'), 'Bits')),
      field('MP3: qualidade', select([128, 192, 256, 320].map((k) => [k, `${k} kbps`]), settings.mp3Kbps, set('mp3Kbps'), 'Qualidade MP3'))));

  /* ---------- Chaves ---------- */
  const keyField = (name, label, hint) => {
    const input = h('input', { class: 'text', type: 'password', autocomplete: 'off', spellcheck: 'false', placeholder: secrets.get(name) ? 'Chave carregada (toque para substituir)' : 'Cole a chave aqui', 'aria-label': label, onchange: () => { if (!input.value.trim()) return; secrets.set(name, input.value); input.value = ''; input.placeholder = 'Chave carregada (toque para substituir)'; toast('Chave guardada apenas nesta sessão.'); } });
    return h('div', { class: 'key' }, field(label, input, hint), button('Remover', () => { secrets.set(name, ''); input.placeholder = 'Cole a chave aqui'; toast('Chave removida desta sessão.'); }, { kind: 'ghost' }));
  };
  const text = (k, label, placeholder, hint, check) => field(label, h('input', { class: 'text', value: settings[k], placeholder, inputMode: 'url', autocapitalize: 'off', onchange: (e) => { const v = e.target.value.trim(); if (v && check && !check.test(v)) { e.target.value = settings[k]; return toast(`Valor inválido para “${label}”.`, 'error'); } set(k)(v); } }), hint);

  /* ---------- IA ---------- */
  const usageText = h('p', { class: 'hint' }), status = h('p', { role: 'status' });
  const models = h('div', { class: 'stack' });
  const paintModels = (list) => {
    const options = list || [{ id: settings.geminiModel || DEFAULT_MODEL, name: settings.geminiModel || `${DEFAULT_MODEL} (padrão)` }];
    models.replaceChildren(field('Modelo de análise', select(options.map((m) => [m.id, m.name]), settings.geminiModel && options.some((m) => m.id === settings.geminiModel) ? settings.geminiModel : options.find((m) => m.id === DEFAULT_MODEL)?.id || options[0].id, set('geminiModel'), 'Modelo'), list ? `${list.length} modelos disponíveis na sua conta.` : 'Teste a conexão para listar os modelos da sua conta.'));
  };
  paintModels();
  const paintUsage = async () => { const u = await usage(); usageText.textContent = `Hoje neste aparelho: ${u.requests} consulta(s), ${u.tokens.toLocaleString('pt-BR')} tokens informados pela API.`; };
  section('ia', 'IA Sonoplasta e Gemini',
    h('div', { class: 'notice' }, h('p', {}, 'Uma chave usada direto no celular fica ao alcance de quem tiver acesso ao aparelho, a extensões ou a código malicioso na mesma página. Restrinja a chave no console do provedor, defina limites de gasto e, para uso por várias pessoas, use um proxy que guarde a chave no servidor.')),
    keyField('gemini', 'Chave da API do Gemini', 'Criada no Google AI Studio. Serve para a análise e para as vozes Gemini.'),
    text('geminiProxy', 'Proxy próprio (opcional)', 'https://seu-proxy.workers.dev/v1beta', 'Com proxy, a chave do Google fica só no servidor; no campo da chave acima, informe a senha de acesso do proxy.', /^https:\/\/|^http:\/\/(localhost|127\.0\.0\.1)/),
    row(button('Testar conexão', async () => { status.textContent = 'Testando…'; try { const list = await listModels(); status.textContent = `Conexão funcionando.`; paintModels(list); } catch (e) { status.textContent = e.message; } }, { icon: 'check', kind: 'primary' })), status, models,
    toggle('Permitir enviar um trecho de áudio', settings.aiSendAudio, set('aiSendAudio'), 'Até 20 s da mixagem, mono. Desligado, só medidas numéricas são enviadas.'),
    field('Limite de consultas por dia', select([5, 10, 20, 50, 100].map((n) => [n, String(n)]), settings.geminiDailyLimit, set('geminiDailyLimit'), 'Limite diário'), 'Proteção local contra gasto inesperado. A cota real é a da sua conta.'), usageText);
  paintUsage().catch(fail);

  /* ---------- Vozes ---------- */
  section('voz', 'Serviços de voz',
    field('Serviço preferido', select(Object.entries(PROVIDERS).map(([k, v]) => [k, v.name]), settings.ttsProvider, set('ttsProvider'), 'Serviço de voz')),
    keyField('googletts', 'Chave do Google Cloud Text-to-Speech'),
    keyField('azure', 'Chave do Azure Speech'),
    text('azureRegion', 'Região do Azure', 'brazilsouth', null, /^[a-z0-9]+$/),
    keyField('elevenlabs', 'Chave da ElevenLabs'),
    text('customTtsUrl', 'Meu servidor de voz', 'https://exemplo.com/tts', null, /^https?:\/\//));

  /* ---------- Cofre ---------- */
  const vault = h('div', { class: 'stack' });
  async function paintVault() {
    const has = await secrets.hasStored();
    vault.replaceChildren(h('p', { class: 'hint' }, has ? 'Há chaves cifradas guardadas neste aparelho.' : 'Por padrão as chaves somem quando o app é fechado. Você pode guardá-las cifradas com uma senha (a senha não é armazenada).'),
      row(has ? button('Destrancar chaves', async () => { const p = await promptDialog('Senha do cofre', '', { type: 'password', ok: 'Destrancar' }); if (p === null) return; try { await secrets.unlock(p); toast('Chaves carregadas nesta sessão.'); app.refresh(); } catch (e) { fail(e); } }, { icon: 'check', kind: 'primary' }) : null,
        button('Guardar chaves cifradas', async () => { if (!Object.values(PROVIDERS).some((p) => p.key && secrets.get(p.key))) return toast('Informe ao menos uma chave antes.', 'warn'); const p = await promptDialog('Crie uma senha', '', { type: 'password', hint: 'Mínimo de 6 caracteres. Se houver um cofre, ele será substituído pelas chaves carregadas agora.' }); if (p === null) return; try { await secrets.persist(p); toast('Chaves guardadas cifradas.'); paintVault(); } catch (e) { fail(e); } }, { icon: 'save' }),
        has ? button('Apagar chaves', async () => { if (await confirmDialog('Apagar o cofre e as chaves da sessão?', { ok: 'Apagar', danger: true })) { await secrets.forget(); app.refresh(); } }, { icon: 'trash', kind: 'danger' }) : null));
  }
  section('cofre', 'Guardar chaves', vault);

  /* ---------- Permissões e instalação ---------- */
  const perm = h('p', {});
  const paintPerm = async () => {
    let state = 'desconhecida';
    try { state = { granted: 'concedida', denied: 'negada (libere nas permissões do site)', prompt: 'ainda não solicitada' }[(await navigator.permissions.query({ name: 'microphone' })).state]; } catch { /* consulta não suportada */ }
    perm.textContent = `Microfone: ${state}.`;
  };
  section('perm', 'Permissões', perm, row(button('Pedir acesso ao microfone', () => task('Solicitando…', async () => { await recorder.openInput(); if (!settings.keepInputOpen) recorder.closeInput(); await paintPerm(); await paintDevices(); toast('Microfone liberado.'); }), { icon: 'mic' })));

  section('app', 'Instalação', h('p', {}, matchMedia('(display-mode: standalone)').matches ? 'O app está instalado.' : 'No Chrome do Android, use o menu ⋮ e “Adicionar à tela inicial” ou “Instalar app”.'),
    app.installPrompt ? button('Instalar agora', async () => { app.installPrompt.prompt(); await app.installPrompt.userChoice; app.installPrompt = null; app.refresh(); }, { icon: 'download', kind: 'primary' }) : null);

  /* ---------- Sobre ---------- */
  const diag = h('dl', { class: 'info' });
  const checks = [['Conexão segura (HTTPS)', isSecureContext], ['AudioWorklet', !!globalThis.AudioWorkletNode], ['Microfone', !!navigator.mediaDevices?.getUserMedia], ['Banco local (IndexedDB)', !!globalThis.indexedDB], ['Modo offline (Service Worker)', 'serviceWorker' in navigator], ['Compartilhar arquivos', !!navigator.canShare], ['Escolher saída de áudio', typeof globalThis.AudioContext?.prototype.setSinkId === 'function']];
  diag.append(...checks.flatMap(([k, v]) => [h('dt', {}, k), h('dd', {}, v ? 'disponível' : 'indisponível')]));
  section('sobre', 'Sobre', h('p', {}, `Estúdio de Bolso, versão ${app.version}. Funciona sem internet depois da primeira abertura. Projetos e áudios ficam somente neste aparelho.`), diag,
    row(button('Verificar integridade dos áudios', () => task('Verificando…', async (step) => {
      const list = await media.list(), used = await media.usage(), bad = [];
      for (const [i, m] of list.entries()) {
        step(`Verificando ${i + 1} de ${list.length}`);
        if (m.kind === 'file') { if (!(await db.get('files', m.id))) bad.push(m.name); }
        else for (let k = 0; k < m.chunks; k++) if (!(await db.get('chunks', [m.id, k]))) { bad.push(m.name); break; }
      }
      const known = new Set(list.map((m) => m.id)), missing = [...used.keys()].filter((id) => !known.has(id));
      toast(bad.length || missing.length ? `Problemas: ${bad.length} áudio(s) danificado(s) (${bad.slice(0, 3).join(', ')}) e ${missing.length} referência(s) ausente(s).` : `${list.length} áudio(s) íntegros e nenhuma referência ausente.`, bad.length || missing.length ? 'error' : 'info');
    }), { icon: 'check' })),
    h('p', { class: 'hint' }, 'Fontes Fira Sans e Anton sob a SIL Open Font License (veja LICENCA-FONTES.txt).'));

  paintInfo(); paintDevices().catch(fail); paintStorage().catch(fail); paintVault().catch(fail); paintPerm();
  const target = location.hash.split('/')[1];
  if (target) requestAnimationFrame(() => page.querySelector(`#cfg-${CSS.escape(target)}`)?.scrollIntoView());
  return { destroy() { alive = false; } };
}
