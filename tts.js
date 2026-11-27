// Camada de provedores de voz. Cada provedor implementa voices() e synth() e declara o que suporta.
// Para acrescentar um serviço, registre um novo objeto em PROVIDERS.
import { secrets, settings } from './prefs.js';
import { encodeWav } from './dsp.js';

const GEMINI = 'https://generativelanguage.googleapis.com/v1beta';
export const geminiBase = () => (settings.geminiProxy || GEMINI).replace(/\/+$/, '');
export function geminiHeaders() {
  const key = secrets.get('gemini');
  if (!key && !settings.geminiProxy) throw new Error('Informe a chave do Gemini (ou o endereço do seu proxy) em Configurações.');
  return { 'Content-Type': 'application/json', ...(key ? { 'x-goog-api-key': key } : {}) };
}

export class ApiError extends Error { constructor(message, status) { super(message); this.status = status; } }

export async function request(url, options = {}, service = 'O serviço', timeout = 60000) {
  if (globalThis.navigator && navigator.onLine === false) throw new ApiError('Sem conexão com a internet. As demais funções do estúdio continuam disponíveis.', 0);
  const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), timeout);
  let res;
  try { res = await fetch(url, { ...options, signal: ctl.signal }); }
  catch (e) { throw new ApiError(e.name === 'AbortError' ? `${service} demorou demais para responder.` : `Não foi possível falar com ${service}. Verifique a conexão, o endereço e se o serviço permite acesso pelo navegador (CORS).`, 0); }
  finally { clearTimeout(timer); }
  if (!res.ok) {
    let detail = '';
    try { const t = await res.text(); const j = JSON.parse(t); detail = j.error?.message || j.detail?.message || j.message || (typeof j.detail === 'string' ? j.detail : ''); detail ||= t.slice(0, 200); } catch { /* corpo não textual */ }
    const why = { 400: 'recusou o pedido', 401: 'não aceitou a chave', 403: 'negou o acesso (chave, permissão ou faturamento)', 404: 'não encontrou o modelo ou a voz', 429: 'atingiu o limite de uso. Aguarde ou confira sua cota' }[res.status] || `respondeu com erro ${res.status}`;
    throw new ApiError(`${service} ${why}.${detail ? ' ' + detail.slice(0, 220) : ''}`, res.status);
  }
  return res;
}

export const base64Bytes = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const xml = (s) => s.replace(/[<>&'"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' })[c]);
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Aplica o dicionário de pronúncia. `wrap` decide como representar a troca. */
export function pronounce(text, dictionary = [], wrap = (from, to) => to) {
  const rules = dictionary.filter((d) => d.from && d.to);
  if (!rules.length) return [{ text }];
  const re = new RegExp(`(?<![\\p{L}\\p{N}])(${rules.map((r) => escapeRe(r.from)).sort((a, b) => b.length - a.length).join('|')})(?![\\p{L}\\p{N}])`, 'giu');
  const out = [];
  let last = 0;
  for (const m of text.matchAll(re)) {
    if (m.index > last) out.push({ text: text.slice(last, m.index) });
    const rule = rules.find((r) => r.from.toLocaleLowerCase('pt-BR') === m[0].toLocaleLowerCase('pt-BR'));
    out.push({ text: m[0], sub: wrap(m[0], rule.to) });
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push({ text: text.slice(last) });
  return out;
}

export const words = (text) => text.split(/\s+/).filter(Boolean);

/** Texto simples com ênfase em maiúsculas (Gemini, ElevenLabs e provedores sem SSML). */
export function plainText(block, dictionary) {
  const marked = words(block.text).map((w, i) => (block.emphasis?.includes(i) ? w.toLocaleUpperCase('pt-BR') : w)).join(' ');
  return pronounce(marked, dictionary).map((p) => p.sub ?? p.text).join('');
}

/** SSML do conteúdo de um bloco: ênfase por palavra e substituições de pronúncia. */
export function ssmlBody(block, dictionary) {
  const render = (s) => pronounce(s, dictionary, (from, to) => `<sub alias="${xml(to)}">${xml(from)}</sub>`).map((p) => p.sub ?? xml(p.text)).join('');
  const groups = [];
  words(block.text).forEach((w, i) => { const em = !!block.emphasis?.includes(i), g = groups[groups.length - 1]; if (g && g.em === em) g.words.push(w); else groups.push({ em, words: [w] }); });
  return groups.map((g) => (g.em ? `<emphasis level="strong">${render(g.words.join(' '))}</emphasis>` : render(g.words.join(' ')))).join(' ');
}
export function prosody(body, { rate = 1, pitch = 0 }) {
  if (Math.abs(rate - 1) < 0.001 && !pitch) return body;
  return `<prosody rate="${Math.round(rate * 100)}%" pitch="${pitch >= 0 ? '+' : ''}${pitch}st">${body}</prosody>`;
}

export const STYLES = [
  ['natural', 'Natural', 'Fale em português do Brasil, de forma natural e clara', null],
  ['narrador', 'Narrador', 'Narre em português do Brasil, com calma, ritmo envolvente e dicção clara', 'narration-professional'],
  ['comercial', 'Locutor comercial', 'Locução publicitária brasileira, energética, sorridente e convincente', 'excited'],
  ['institucional', 'Institucional', 'Tom institucional brasileiro, sóbrio, confiante e acolhedor', 'calm'],
  ['radio', 'Rádio', 'Locutor de rádio brasileiro, voz projetada, animada e próxima do ouvinte', 'cheerful'],
  ['expressivo', 'Expressivo', 'Fale em português do Brasil com muita expressividade e emoção', 'hopeful'],
  ['pregacao', 'Pregação', 'Tom de pregação em português do Brasil, fervoroso, pausado e respeitoso', 'serious'],
];

const GEMINI_F = 'Achernar Aoede Autonoe Callirrhoe Despina Erinome Gacrux Kore Laomedeia Leda Pulcherrima Sulafat Vindemiatrix Zephyr'.split(' ');
const GEMINI_M = 'Achird Algenib Algieba Alnilam Charon Enceladus Fenrir Iapetus Orus Puck Rasalgethi Sadachbia Sadaltager Schedar Umbriel Zubenelgenubi'.split(' ');

export const PROVIDERS = {
  gemini: {
    name: 'Google Gemini TTS', key: 'gemini', supports: { rate: false, pitch: false, style: true, ssml: false },
    note: 'Estilo e ritmo são pedidos em linguagem natural. Na camada gratuita, o conteúdo pode ser usado pelo Google para melhorar produtos.',
    models: ['gemini-3.8-flash-tts', 'gemini-3.8-flash-lite-tts'],
    async voices() { return [...GEMINI_F.map((n) => ({ id: n, name: n, gender: 'F' })), ...GEMINI_M.map((n) => ({ id: n, name: n, gender: 'M' }))]; },
    async synth({ block, voice, dictionary, style, model }) {
      const text = plainText(block, dictionary);
      const pace = block.rate > 1.08 ? ', em ritmo mais rápido' : block.rate < 0.92 ? ', devagar' : '';
      const direction = (STYLES.find((s) => s[0] === style) || STYLES[0])[2] + pace;
      const url = `${geminiBase()}/models/${model || this.models[0]}:generateContent`;
      const call = (body) => request(url, { method: 'POST', headers: geminiHeaders(), body: JSON.stringify(body) }, 'O Gemini', 120000);
      let res;
      try {
        res = await call({ contents: [{ role: 'user', parts: [{ text, speech_metadata: { style: direction } }] }], generationConfig: { responseModalities: ['AUDIO'], speechConfig: { voiceConfig: { voice } } } });
      } catch (e) {
        if (e.status !== 400) throw e; // formato anterior da API
        res = await call({ contents: [{ parts: [{ text: `${direction}: ${text}` }] }], generationConfig: { responseModalities: ['AUDIO'], speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } } } } });
      }
      const part = (await res.json()).candidates?.[0]?.content?.parts?.find((p) => p.inlineData || p.inline_data);
      const data = part?.inlineData || part?.inline_data;
      if (!data?.data) throw new Error('O Gemini não devolveu áudio. Revise o texto e o modelo escolhido.');
      const bytes = base64Bytes(data.data);
      if (bytes[0] === 82 && bytes[1] === 73 && bytes[2] === 70 && bytes[3] === 70) return bytes;
      const rate = Number(/rate=(\d+)/.exec(data.mimeType || data.mime_type || '')?.[1]) || 24000;
      const view = new DataView(bytes.buffer), pcm = new Float32Array(bytes.length >> 1);
      for (let i = 0; i < pcm.length; i++) pcm[i] = view.getInt16(i * 2, true) / 32768;
      return encodeWav([pcm], rate, 16, false);
    },
  },
  google: {
    name: 'Google Cloud Text-to-Speech', key: 'googletts', supports: { rate: true, pitch: true, style: false, ssml: true },
    note: 'Exige projeto no Google Cloud com faturamento ativo. Vozes Chirp não aceitam ajuste de altura nem ênfase.',
    async voices() {
      const j = await (await request('https://texttospeech.googleapis.com/v1/voices?languageCode=pt-BR', { headers: this.headers() }, 'O Google Cloud TTS')).json();
      return (j.voices || []).map((v) => ({ id: v.name, name: v.name.replace('pt-BR-', ''), gender: v.ssmlGender === 'FEMALE' ? 'F' : v.ssmlGender === 'MALE' ? 'M' : '' })).sort((a, b) => a.name.localeCompare(b.name));
    },
    headers() { const key = secrets.get('googletts'); if (!key) throw new Error('Informe a chave do Google Cloud TTS em Configurações.'); return { 'Content-Type': 'application/json', 'x-goog-api-key': key }; },
    body({ block, voice, dictionary }) {
      const chirp = /Chirp/i.test(voice);
      return {
        input: chirp ? { text: plainText({ ...block, emphasis: [] }, dictionary) } : { ssml: `<speak>${prosody(ssmlBody(block, dictionary), { pitch: block.pitch })}</speak>` },
        voice: { languageCode: 'pt-BR', name: voice },
        audioConfig: { audioEncoding: 'LINEAR16', speakingRate: block.rate },
      };
    },
    async synth(a) {
      const j = await (await request('https://texttospeech.googleapis.com/v1/text:synthesize', { method: 'POST', headers: this.headers(), body: JSON.stringify(this.body(a)) }, 'O Google Cloud TTS')).json();
      if (!j.audioContent) throw new Error('O Google Cloud TTS não devolveu áudio.');
      return base64Bytes(j.audioContent);
    },
  },
  azure: {
    name: 'Microsoft Azure Speech', key: 'azure', supports: { rate: true, pitch: true, style: true, ssml: true },
    note: 'Use a chave e a região do seu recurso de Fala. Estilos de emoção só valem nas vozes que os oferecem.',
    url(path) { if (!/^[a-z0-9]+$/.test(settings.azureRegion)) throw new Error('Região do Azure inválida.'); return `https://${settings.azureRegion}.tts.speech.microsoft.com/cognitiveservices/${path}`; },
    key_() { const k = secrets.get('azure'); if (!k) throw new Error('Informe a chave do Azure em Configurações.'); return { 'Ocp-Apim-Subscription-Key': k }; },
    async voices() {
      const j = await (await request(this.url('voices/list'), { headers: this.key_() }, 'O Azure')).json();
      return j.filter((v) => v.Locale === 'pt-BR' || (v.SecondaryLocaleList || []).includes('pt-BR')).map((v) => ({ id: v.ShortName, name: v.DisplayName + (v.Locale === 'pt-BR' ? '' : ' (multilíngue)'), gender: v.Gender === 'Female' ? 'F' : 'M', styles: v.StyleList || [] }));
    },
    ssml({ block, voice, dictionary, style }) {
      let inner = prosody(ssmlBody(block, dictionary), { rate: block.rate, pitch: block.pitch });
      const express = STYLES.find((s) => s[0] === style)?.[3];
      if (express) inner = `<mstts:express-as style="${express}">${inner}</mstts:express-as>`;
      return `<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xmlns:mstts="https://www.w3.org/2001/mstts" xml:lang="pt-BR"><voice name="${xml(voice)}"><lang xml:lang="pt-BR">${inner}</lang></voice></speak>`;
    },
    async synth(a) {
      const res = await request(this.url('v1'), { method: 'POST', headers: { ...this.key_(), 'Content-Type': 'application/ssml+xml', 'X-Microsoft-OutputFormat': 'riff-24khz-16bit-mono-pcm' }, body: this.ssml(a) }, 'O Azure');
      return new Uint8Array(await res.arrayBuffer());
    },
  },
  elevenlabs: {
    name: 'ElevenLabs', key: 'elevenlabs', supports: { rate: true, pitch: false, style: false, ssml: false },
    note: 'O direito de uso comercial depende do seu plano: confira os termos antes de publicar. Velocidade entre 70% e 120%.',
    headers() { const k = secrets.get('elevenlabs'); if (!k) throw new Error('Informe a chave da ElevenLabs em Configurações.'); return { 'xi-api-key': k, 'Content-Type': 'application/json' }; },
    models: ['eleven_multilingual_v2', 'eleven_flash_v2_5'],
    async voices() {
      const j = await (await request('https://api.elevenlabs.io/v1/voices', { headers: this.headers() }, 'A ElevenLabs')).json();
      return (j.voices || []).map((v) => ({ id: v.voice_id, name: v.name, gender: v.labels?.gender === 'female' ? 'F' : v.labels?.gender === 'male' ? 'M' : '' }));
    },
    async synth({ block, voice, dictionary, model }) {
      const res = await request(`https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voice)}?output_format=mp3_44100_128`, { method: 'POST', headers: this.headers(), body: JSON.stringify({ text: plainText(block, dictionary), model_id: model || this.models[0], voice_settings: { stability: 0.5, similarity_boost: 0.75, speed: Math.min(1.2, Math.max(0.7, block.rate)) } }) }, 'A ElevenLabs');
      return new Uint8Array(await res.arrayBuffer());
    },
  },
  custom: {
    name: 'Meu servidor (HTTP)', supports: { rate: true, pitch: true, style: true, ssml: true },
    note: 'Envia um POST com JSON ao seu endereço e espera um arquivo de áudio. Veja o formato na documentação.',
    url() { if (!/^https?:\/\//.test(settings.customTtsUrl)) throw new Error('Informe o endereço do seu servidor de voz em Configurações.'); return settings.customTtsUrl.replace(/\/+$/, ''); },
    async voices() {
      try { const j = await (await request(this.url() + '/voices', {}, 'Seu servidor')).json(); return j.map((v) => ({ id: String(v.id), name: String(v.name || v.id), gender: v.gender || '' })); }
      catch (e) { if (e.status === 404) return [{ id: 'padrao', name: 'Voz padrão', gender: '' }]; throw e; }
    },
    async synth({ block, voice, dictionary, style }) {
      const res = await request(this.url(), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: plainText(block, dictionary), ssml: `<speak>${prosody(ssmlBody(block, dictionary), block)}</speak>`, voice, rate: block.rate, pitch: block.pitch, style, language: 'pt-BR' }) }, 'Seu servidor');
      return new Uint8Array(await res.arrayBuffer());
    },
  },
};

export const newBlock = (text = '') => ({ id: Math.random().toString(36).slice(2, 9), text, emphasis: [], rate: 1, pitch: 0, pause: 0.35, gain: 0 });
export function splitSentences(text) {
  return text.replace(/\r/g, '').split(/(?<=[.!?…])\s+|\n+/).map((s) => s.trim()).filter(Boolean);
}

/** Junta os blocos já sintetizados com pausas exatas e volume por trecho. */
export function assemble(parts, sampleRate) {
  const lengths = parts.map((p) => p.pcm.length + Math.round(p.pause * sampleRate));
  const out = new Float32Array(lengths.reduce((a, b) => a + b, 0));
  let at = 0;
  parts.forEach((p, i) => {
    const g = Math.pow(10, p.gain / 20), fade = Math.min(240, p.pcm.length >> 1);
    for (let k = 0; k < p.pcm.length; k++) out[at + k] = Math.max(-1, Math.min(1, p.pcm[k] * g * Math.min(1, k / fade, (p.pcm.length - 1 - k) / fade)));
    at += lengths[i];
  });
  return out;
}
