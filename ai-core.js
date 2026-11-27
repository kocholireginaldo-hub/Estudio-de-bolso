// Núcleo da IA Sonoplasta, sem dependência de rede: regras locais, validador e aplicação.
// Nenhuma ação daqui toca em áudio gravado — só em parâmetros reversíveis da mixagem.
import { EFFECTS, sanitize, newEffect, defaults } from './effects.js';
import { clamp } from './dsp.js';

export const PROFILES = {
  musica: { name: 'Música completa', lufs: -14, pan: true, reverb: -18, bed: -4 },
  pregacao: { name: 'Voz para pregação', lufs: -16, reverb: -26, bed: -16 },
  comercial: { name: 'Locução comercial', lufs: -12, bed: -13 },
  vinheta: { name: 'Vinheta', lufs: -12, reverb: -20, bed: -10 },
  podcast: { name: 'Podcast', lufs: -16, bed: -17 },
  instrumental: { name: 'Instrumental', lufs: -15, pan: true, reverb: -20, bed: -3 },
  mixagem: { name: 'Mixagem musical', lufs: null, pan: true, reverb: -19, bed: -4 },
  master: { name: 'Masterização', lufs: -14, masterOnly: true },
};

export const AI_EFFECTS = ['filter', 'denoise', 'gate', 'peq', 'eq10', 'deesser', 'compressor', 'saturation', 'chorus', 'delay', 'reverb', 'limiter'];

/** Limites mais estreitos que os dos processadores: a IA não pode fazer ajustes extremos. */
export const AI_LIMITS = {
  volume: [-24, 9], masterVolume: [-24, 6], gain: [-12, 18], pan: [-0.8, 0.8], send: [-60, -8],
  params: {
    peq: { lsGain: [-9, 9], p1Gain: [-9, 9], p2Gain: [-9, 9], p3Gain: [-9, 9], hsGain: [-9, 9], p1Q: [0.3, 8], p2Q: [0.3, 8], p3Q: [0.3, 8], hpFreq: [20, 300], lpFreq: [5000, 20000] },
    eq10: Object.fromEntries(Array.from({ length: 10 }, (_, i) => ['b' + i, [-9, 9]])),
    compressor: { threshold: [-45, -4], ratio: [1, 8], makeup: [0, 12] },
    limiter: { gain: [-12, 14], ceiling: [-6, -0.5] },
    gate: { threshold: [-70, -28], range: [-30, 0] },
    deesser: { range: [0, 12] },
    denoise: { amount: [0, 20] },
    saturation: { drive: [0, 0.4] },
    chorus: { mix: [0, 0.4] },
    reverb: { mix: [0, 0.35], decay: [0.2, 4] },
    delay: { mix: [0, 0.3], feedback: [0, 0.6] },
  },
};
export const MAX_ACTIONS = 80;

/** Aceita apenas ações conhecidas, sobre faixas existentes, com valores dentro dos limites. */
export function validateActions(list, project) {
  const valid = [], rejected = [];
  const no = (action, why) => rejected.push({ action, why });
  if (!Array.isArray(list)) return { valid, rejected: [{ action: list, why: 'A resposta não contém uma lista de ações.' }] };
  for (const raw of list.slice(0, MAX_ACTIONS)) {
    if (!raw || typeof raw !== 'object') { no(raw, 'Ação ilegível.'); continue; }
    const master = raw.track === 'master', t = master ? null : project.tracks.find((x) => x.id === raw.track);
    if (!master && !t) { no(raw, 'Faixa inexistente.'); continue; }
    const reason = typeof raw.reason === 'string' ? raw.reason.slice(0, 220) : '';
    const number = (range) => (typeof raw.value === 'number' && Number.isFinite(raw.value) ? +clamp(raw.value, ...range).toFixed(3) : null);
    const push = (a) => valid.push({ type: raw.type, track: raw.track, ...a, reason });
    if (raw.type === 'set_volume' || raw.type === 'set_gain' || raw.type === 'set_pan') {
      if (master && raw.type !== 'set_volume') { no(raw, 'O Master aceita apenas volume e efeitos.'); continue; }
      if (t?.frozen && raw.type === 'set_gain') { no(raw, 'Faixa congelada.'); continue; }
      const v = number(raw.type === 'set_volume' ? AI_LIMITS[master ? 'masterVolume' : 'volume'] : AI_LIMITS[raw.type.slice(4)]);
      v === null ? no(raw, 'Valor numérico ausente.') : push({ value: v });
    } else if (raw.type === 'set_send') {
      if (master || !['reverb', 'delay'].includes(raw.send)) { no(raw, 'Envio inválido.'); continue; }
      const v = number(AI_LIMITS.send);
      v === null ? no(raw, 'Valor numérico ausente.') : push({ send: raw.send, value: v });
    } else if (raw.type === 'set_effect') {
      if (!AI_EFFECTS.includes(raw.effect) || !EFFECTS[raw.effect]) { no(raw, 'Processador inexistente ou não permitido.'); continue; }
      if (t?.frozen) { no(raw, 'Faixa congelada.'); continue; }
      const params = {}, spec = Object.fromEntries(EFFECTS[raw.effect].params.map((p) => [p.k, p]));
      for (const [k, v] of Object.entries(raw.params && typeof raw.params === 'object' ? raw.params : {})) {
        const s = Object.hasOwn(spec, k) ? spec[k] : null;
        if (!s) continue;
        if (s.type === 'bool') { if (typeof v === 'boolean') params[k] = v; }
        else if (s.type === 'select') { const hit = s.options.find((o) => String(o[0]) === String(v)); if (hit) params[k] = hit[0]; }
        else if (typeof v === 'number' && Number.isFinite(v)) params[k] = +clamp(clamp(v, s.min, s.max), ...(AI_LIMITS.params[raw.effect]?.[k] || [s.min, s.max])).toFixed(3);
      }
      if (!Object.keys(params).length) { no(raw, 'Nenhum parâmetro válido.'); continue; }
      push({ effect: raw.effect, params });
    } else no(raw, 'Operação não disponível.');
  }
  if (list.length > MAX_ACTIONS) no({}, `Somente as primeiras ${MAX_ACTIONS} ações foram consideradas.`);
  return { valid, rejected };
}

function upsert(list, type, params) {
  const found = list.find((e) => e.type === type);
  if (found) { found.params = sanitize(type, { ...found.params, ...params }); found.enabled = true; return; }
  // valores não informados partem do padrão, limitados como os demais
  const base = defaults(type);
  for (const [k, range] of Object.entries(AI_LIMITS.params[type] || {})) if (typeof base[k] === 'number') base[k] = clamp(base[k], ...range);
  const rank = AI_EFFECTS.indexOf(type), at = list.findIndex((e) => AI_EFFECTS.indexOf(e.type) > rank);
  list.splice(at < 0 ? list.length : at, 0, newEffect(type, { ...base, ...params }));
}

export function applyActions(project, actions) {
  for (const a of actions) {
    const t = a.track === 'master' ? project.master : project.tracks.find((x) => x.id === a.track);
    if (!t) continue;
    if (a.type === 'set_volume') t.volume = a.value;
    else if (a.type === 'set_gain') t.gain = a.value;
    else if (a.type === 'set_pan') t.pan = a.value;
    else if (a.type === 'set_send') { t.sends[a.send] = a.value; if (a.send === 'reverb' && project.buses.reverb.level < -30) project.buses.reverb.level = 0; }
    else if (a.type === 'set_effect') upsert(t.effects, a.effect, a.params);
  }
  return project;
}

const ROLE = { voz: 'voice', microfone: 'voice', locucao: 'voice', pregacao: 'voice', coral: 'choir', violao: 'guitar', guitarra: 'guitar', baixo: 'bass', bateria: 'drums', piano: 'keys', teclado: 'keys', instrumento: 'keys', playback: 'bed', importado: 'bed', efeitos: 'fx', outro: 'other' };
export const roleOf = (t) => ROLE[t.type] || 'other';
const OFFSET = { voice: 0, choir: -4, guitar: -6, keys: -6, bass: -5, drums: -3, fx: -8, other: -5, bed: -3 };
const br = (v) => v.toFixed(1).replace('.', ',');

/**
 * Regras locais. `analysis` = { mix, tracks: { id: medidas } } medidas após os efeitos atuais,
 * antes do fader.
 */
export function planLocal(analysis, project, profileId = 'musica') {
  const prof = PROFILES[profileId] || PROFILES.musica, actions = [], notes = [];
  const add = (track, type, extra, reason) => actions.push({ type, track, ...extra, reason });
  const fx = (track, effect, params, reason) => add(track, 'set_effect', { effect, params }, reason);
  const live = project.tracks.filter((t) => analysis.tracks[t.id] && analysis.tracks[t.id].peakDb > -60);
  const hasVoice = live.some((t) => roleOf(t) === 'voice');

  for (const t of live) {
    const m = analysis.tracks[t.id], role = roleOf(t), b = m.bandsDb;
    if (m.clipEvents > 2 || m.clippedSamples > 40) notes.push(`${t.name}: há distorção por saturação digital (${m.clipEvents} ocorrências). Nenhum processamento recupera o trecho; considere regravar com menos ganho.`);
    if (m.snrDb < 20 && role === 'voice') notes.push(`${t.name}: o ruído está a apenas ${br(m.snrDb)} dB da voz. Gravar mais perto do microfone ajuda mais do que processar.`);
    if (m.crestDb < 7 && m.rmsDb > -30) notes.push(`${t.name}: picos e média diferem só ${br(m.crestDb)} dB. Pode ser compressão ou limitação em excesso (sons contínuos também medem assim).`);
    const boomy = b && !['bass', 'drums'].includes(role) && b.grave - b['médio'] > 12;
    const harsh = b && ['voice', 'choir', 'guitar', 'keys'].includes(role) && Math.max(b['médio-agudo'], b['presença']) - b['médio'] > 8;
    if (boomy) notes.push(`${t.name}: excesso de graves em relação aos médios.`);
    if (harsh) notes.push(`${t.name}: frequências entre os médios-agudos e a presença estão fortes e podem soar agressivos.`);
    if (prof.masterOnly) continue;
    if (t.frozen) { notes.push(`${t.name} está congelada: só volume e panorama podem mudar.`); }

    const hp = { voice: 90, choir: 120, guitar: 80, keys: 40, bass: 35, drums: 30 }[role];
    const eq = hp ? { hpOn: true, hpFreq: hp, hpSlope: role === 'voice' ? 24 : 12 } : {};
    const why = hp ? [`corta ruídos abaixo de ${hp} Hz`] : [];
    if (b) {
      if (['voice', 'choir', 'guitar'].includes(role) && b['médio-grave'] - b['médio'] > 4) { Object.assign(eq, { p1Freq: 300, p1Gain: -clamp((b['médio-grave'] - b['médio'] - 4) * 0.5 + 1.5, 1.5, 4), p1Q: 1.2 }); why.push('reduz o embolado em 300 Hz'); }
      if (role === 'voice' && b['presença'] - b['médio'] < -16) { Object.assign(eq, { p3Freq: 3500, p3Gain: clamp((-16 - (b['presença'] - b['médio'])) * 0.25 + 1.5, 1.5, 4), p3Q: 0.9 }); why.push('realça a inteligibilidade em 3,5 kHz'); }
      if (role === 'bass' && b['médio-grave'] - b.grave > -3) { Object.assign(eq, { p1Freq: 280, p1Gain: -2.5, p1Q: 1.2 }); why.push('define o baixo'); }
      if (boomy && ['choir', 'guitar', 'keys', 'other'].includes(role)) { Object.assign(eq, { lsFreq: 160, lsGain: -3 }); why.push('reduz o excesso de graves'); }
      if (harsh) { Object.assign(eq, { p3Freq: 3000, p3Gain: -2.5, p3Q: 1.2 }); why.push('suaviza os médios-agudos'); }
      if (role === 'bed' && hasVoice) { Object.assign(eq, { p2Freq: 2200, p2Gain: -3, p2Q: 0.8 }); why.push('abre espaço para a voz em 2,2 kHz'); }
    }
    const res = m.resonances?.[0];
    if (res && res.excess > 30 && role === 'voice' && res.freq > 150) { Object.assign(eq, { p2Freq: res.freq, p2Gain: -3, p2Q: 5 }); why.push(`atenua ressonância em ${res.freq} Hz`); }
    if (why.length) fx(t.id, 'peq', eq, why.join('; ') + '.');
    if (m.hum) fx(t.id, 'filter', { type: 'notch', freq: m.hum, q: 12, slope: 12 }, `Zumbido de ${m.hum} Hz detectado nas pausas.`);
    if (role === 'voice') {
      if (m.noiseFloorDb > -62 && m.snrDb < 45) fx(t.id, 'denoise', { amount: clamp(Math.round((m.noiseFloorDb + 62) * 0.8 + 8), 8, 18), sensitivity: 1.4 }, `Ruído de fundo em ${br(m.noiseFloorDb)} dBFS.`);
      if (b && b['sibilância'] - b['presença'] > -3 && b['sibilância'] - b['médio'] > -18) fx(t.id, 'deesser', { freq: 6500, threshold: clamp(m.rmsDb - 10, -45, -20), range: 7 }, 'Sibilância forte nos “s”.');
    }
    if (['voice', 'choir', 'bass', 'drums', 'guitar'].includes(role) && m.dynamicRangeDb > (role === 'voice' ? 9 : 14)) {
      const ratio = role === 'voice' ? (profileId === 'comercial' ? 4.5 : 3) : role === 'bass' ? 3.5 : 2.5;
      const threshold = clamp(Math.round(m.rmsDb + 3), -40, -8);
      fx(t.id, 'compressor', { threshold, ratio, attack: role === 'drums' ? 25 : 10, release: 140, knee: 8, makeup: clamp(Math.round((-threshold - 12) * (1 - 1 / ratio) * 0.4), 0, 6) }, `Variação de ${br(m.dynamicRangeDb)} dB entre trechos fortes e fracos.`);
    }

    // equilíbrio de volumes por loudness medido
    if (m.lufs > -70) {
      const offset = role === 'bed' ? (hasVoice ? prof.bed : 0) : OFFSET[role];
      let need = -18 + offset - m.lufs;
      if (need > 8 && !t.frozen) {
        const g = clamp(t.gain + need - 4, -12, 18);
        add(t.id, 'set_gain', { value: +g.toFixed(1) }, `Faixa gravada baixa (${br(m.lufs)} LUFS): ajuste de ganho de entrada.`);
        need -= g - t.gain;
      }
      add(t.id, 'set_volume', { value: +clamp(need, -24, 9).toFixed(1) }, `Equilíbrio: ${br(m.lufs)} LUFS medidos nesta faixa.`);
    }
    if (prof.reverb && ['voice', 'choir', 'guitar'].includes(role)) add(t.id, 'set_send', { send: 'reverb', value: prof.reverb + (role === 'guitar' ? -3 : 0) }, 'Ambiência discreta para integrar.');
  }

  if (prof.pan) {
    const side = live.filter((t) => ['guitar', 'keys', 'choir'].includes(roleOf(t)) && Math.abs(t.pan) < 0.02);
    if (side.length > 1) side.forEach((t, i) => add(t.id, 'set_pan', { value: (i % 2 ? 1 : -1) * Math.max(0.2, 0.45 - Math.floor(i / 2) * 0.12) }, 'Distribui os instrumentos no estéreo para reduzir mascaramento.'));
  }

  // fontes diferentes disputando a mesma região, no mesmo ponto do estéreo e em volume parecido
  const dominant = (m) => Object.entries(m.bandsDb || {}).sort((x, y) => y[1] - x[1])[0]?.[0];
  let clashes = 0;
  for (let i = 0; i < live.length && clashes < 3 && !prof.masterOnly; i++) for (let j = i + 1; j < live.length && clashes < 3; j++) {
    const [x, y] = [live[i], live[j]], [mx, my] = [analysis.tracks[x.id], analysis.tracks[y.id]], band = dominant(mx);
    if (band && band === dominant(my) && roleOf(x) !== 'bed' && roleOf(y) !== 'bed' && Math.abs(x.pan - y.pan) < 0.15 && Math.abs(mx.lufs + x.volume - my.lufs - y.volume) < 6) {
      notes.push(`Possível conflito entre ${x.name} e ${y.name}: as duas concentram energia na região “${band}”. Separe com panorama, equalização ou volume.`); clashes++;
    }
  }

  const mix = analysis.mix;
  if (prof.lufs === null) {
    add('master', 'set_volume', { value: 0 }, 'Mixagem sem aumento de volume final.');
    fx('master', 'limiter', { gain: 0, ceiling: -3, release: 80 }, 'Mantém folga de pico para a masterização.');
  } else {
    const eq = { hpOn: true, hpFreq: 28, hpSlope: 12 };
    if (mix.bandsDb) {
      if (mix.bandsDb['médio-grave'] - mix.bandsDb['médio'] > 7) Object.assign(eq, { p1Freq: 300, p1Gain: -1.5, p1Q: 0.8 });
      if (mix.bandsDb.ar - mix.bandsDb['médio'] < -30) Object.assign(eq, { hsFreq: 10000, hsGain: 1.5 });
    }
    fx('master', 'peq', eq, 'Limpeza e equilíbrio geral.');
    fx('master', 'compressor', { threshold: -18, ratio: profileId === 'comercial' || profileId === 'vinheta' ? 2.8 : 1.8, attack: 25, release: 200, knee: 12, makeup: 1 }, 'Compressão leve para dar coesão.');
    add('master', 'set_volume', { value: 0 }, 'O volume final passa a ser definido pelo limiter.');
    fx('master', 'limiter', { gain: +clamp(prof.lufs - mix.lufs, -12, 12).toFixed(1), ceiling: -1.3, release: 80 }, `Aproxima de ${prof.lufs} LUFS com picos abaixo de −1 dB.`);
  }
  if (mix.silenceRatio > 0.4) notes.push('Boa parte do projeto está em silêncio; confira se há trechos sobrando.');
  if (!live.length) notes.push('Nenhuma faixa com som audível foi encontrada.');
  return { actions, notes };
}
