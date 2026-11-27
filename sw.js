// Modo offline: guarda todos os arquivos do app. Mude VERSION a cada publicação.
const VERSION = 'estudio-1.0.0';
const FILES = [
  './', 'index.html', 'styles.css', 'manifest.json',
  'ai-core.js', 'ai.js', 'app.js', 'beat-core.js', 'dsp-worklet.js', 'dsp.js', 'edit.js', 'effects.js', 'engine.js', 'jobs.js', 'mp3-encoder.js', 'mp3-tables.js', 'prefs.js', 'presets.js', 'project-io.js', 'recorder.js', 'storage.js', 'store.js', 'synth.js', 'timeline.js', 'tts.js', 'ui.js', 'view-ai.js', 'view-beats.js', 'view-channel.js', 'view-editor.js', 'view-home.js', 'view-instruments.js', 'view-library.js', 'view-mixer.js', 'view-player.js', 'view-settings.js', 'view-tracks.js', 'view-voice.js', 'worker.js', 'zip.js', 'font-bold.woff', 'font-display.woff', 'font-medium.woff', 'font-regular.woff', 'icon-192.png', 'icon-512.png', 'icon-maskable-512.png',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(FILES.map((f) => new Request(f, { cache: 'reload' })))));
});
// A versão nova só assume quando todas as abas antigas forem fechadas, sem trocar código em uso.
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k.startsWith('estudio-') && k !== VERSION).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  // chamadas a serviços externos nunca passam pelo cache
  if (e.request.method !== 'GET' || url.origin !== self.location.origin) return;
  e.respondWith(caches.open(VERSION).then(async (cache) => {
    const hit = await cache.match(e.request, { ignoreSearch: true });
    if (hit) return hit;
    try { return await fetch(e.request); }
    catch (err) { if (e.request.mode === 'navigate') return cache.match('index.html'); throw err; }
  }));
});
