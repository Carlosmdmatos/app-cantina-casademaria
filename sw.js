// Service worker: guarda os arquivos do app para funcionar sem internet.
//
// Estratégia "internet primeiro": com internet, cada arquivo vem da rede (e a cópia guardada é
// atualizada); sem internet, ou se a rede demorar mais de 3 segundos, usa a cópia guardada.
// Assim o celular nunca fica preso numa versão antiga, mesmo que o CDN do GitHub Pages demore
// alguns minutos para entregar a versão nova depois de uma publicação.
// Aumentar VERSAO continua sendo recomendado a cada publicação (força a atualização completa).
const VERSAO = 'cantina-v8';
const ESPERA_REDE_MS = 3000;
const ARQUIVOS = [
  './',
  './index.html',
  './styles.css',
  './app.js',
  './config.js',
  './manifest.webmanifest',
  './icones/logo.png',
  './icones/icone-192.png',
  './icones/icone-512.png'
];

self.addEventListener('install', (e) => {
  e.waitUntil(
    caches.open(VERSAO)
      .then((c) => c.addAll(ARQUIVOS.map((u) => new Request(u, { cache: 'reload' }))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((nomes) => Promise.all(nomes.filter((n) => n !== VERSAO).map((n) => caches.delete(n))))
      .then(() => self.clients.claim())
  );
});

// A cópia guardada é identificada pelo endereço sem "?…".
function chave(req) {
  const u = new URL(req.url);
  return u.origin + u.pathname;
}

async function internetPrimeiro(req) {
  const cache = await caches.open(VERSAO);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ESPERA_REDE_MS);
  try {
    const resp = await fetch(req, { signal: ctrl.signal, cache: 'no-cache' });
    clearTimeout(timer);
    if (resp.ok) cache.put(chave(req), resp.clone());
    return resp;
  } catch (err) {
    clearTimeout(timer);
    const guardado = await cache.match(chave(req)) || await caches.match(req, { ignoreSearch: true });
    if (guardado) return guardado;
    throw err;
  }
}

self.addEventListener('fetch', (e) => {
  const req = e.request;
  // Chamadas à API (outro domínio) e POSTs nunca passam pelo cache.
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) return;
  e.respondWith(internetPrimeiro(req));
});
