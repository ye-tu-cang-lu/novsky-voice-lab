const CACHE = 'novsky-voice-lab-v58';
const ASSETS = ['./', 'index.html', 'manifest.json', 'assets/css/app.css', 'recorder/audio-tools.js', 'recorder/recorder.js','recorder/db.js','recorder/reliability.js','recorder/tts.js','recorder/fit.js','dataset/pinyin-pro.js','dataset/long-texts.js','dataset/full-pinyin.js','dataset/simple-pinyin.js','dataset/syllables.js','dataset/pinyin-parser.js','dataset/text-library.js','dataset/coverage.js','dataset/optimizer.js'];
self.addEventListener('install', (e) => { e.waitUntil(caches.open(CACHE).then((c) => c.addAll(ASSETS)).then(() => self.skipWaiting())); });
self.addEventListener('activate', (e) => { e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', (e) => { e.respondWith(caches.match(e.request).then((hit) => hit || fetch(e.request))); });
