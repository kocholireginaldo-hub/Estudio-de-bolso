// Preferências do aparelho (não fazem parte do projeto).
import { kv, media } from './storage.js';
import { engine } from './engine.js';

export const DEFAULTS = {
  sampleRate: 0, latencyHint: 'interactive', inputId: '', outputId: '',
  monitor: false, monitorFx: false, monitorDb: -6, playbackDb: 0, keepInputOpen: false,
  countInBars: 1, preRoll: 2, measuredLatency: null, latencyOffsetMs: 0,
  exportFormat: 'wav', wavBits: 24, mp3Kbps: 192, exportRate: 48000, exportNormalize: 'off',
  compactMixer: false, reduceMotion: false, haptics: true,
  aiLevel: 'assistente', aiProvider: 'local', geminiModel: '', geminiProxy: '', aiSendAudio: false, geminiDailyLimit: 20,
  ttsProvider: 'gemini', azureRegion: 'brazilsouth', customTtsUrl: '',
};

export const settings = { ...DEFAULTS };

function apply() {
  Object.assign(engine.settings, { sampleRate: settings.sampleRate, latencyHint: settings.latencyHint, outputId: settings.outputId });
  media.decodeRate = settings.sampleRate || 48000;
  globalThis.document?.documentElement.classList.toggle('calm', settings.reduceMotion);
}

export async function loadSettings() { Object.assign(settings, await kv.get('settings', {})); apply(); }
export async function saveSettings(patch) { Object.assign(settings, patch); apply(); await kv.set('settings', { ...settings }); }

/* ---------- Chaves de serviços externos ----------
 * Padrão: apenas na memória (somem ao fechar). Opcionalmente gravadas cifradas
 * (AES-GCM, chave derivada de uma senha por PBKDF2). Nunca entram em projetos ou exportações.
 */
const session = new Map();
const b64 = (u8) => btoa(String.fromCharCode(...u8));
const un64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

async function derive(pass, salt) {
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(pass), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', salt, iterations: 310000, hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

export const secrets = {
  get: (name) => session.get(name) || '',
  set(name, value) { value ? session.set(name, value.trim()) : session.delete(name); },
  hasStored: async () => !!(await kv.get('vault')),
  async persist(passphrase) {
    if (!passphrase || passphrase.length < 6) throw new Error('Use uma senha com pelo menos 6 caracteres.');
    const salt = crypto.getRandomValues(new Uint8Array(16)), iv = crypto.getRandomValues(new Uint8Array(12));
    const data = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await derive(passphrase, salt), new TextEncoder().encode(JSON.stringify([...session]))));
    await kv.set('vault', { salt: b64(salt), iv: b64(iv), data: b64(data) });
  },
  async unlock(passphrase) {
    const v = await kv.get('vault');
    if (!v) throw new Error('Não há chaves guardadas neste aparelho.');
    try {
      const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: un64(v.iv) }, await derive(passphrase, un64(v.salt)), un64(v.data));
      for (const [k, val] of JSON.parse(new TextDecoder().decode(plain))) session.set(k, val);
    } catch { throw new Error('Senha incorreta.'); }
  },
  async forget() { session.clear(); await kv.del('vault'); },
};
