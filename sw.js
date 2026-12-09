// An experiment: the page's own files, served to it by the browser with changes laid over them.
//
// A change is small: in one file, these exact words become those. The changes are kept in this
// browser (see nano.html, which makes them) and nowhere else. When the page asks for a file,
// this worker fetches it as the host has it and applies the changes that still fit: one whose
// words are no longer found exactly once is left out, so the file as the host has it moves on
// underneath and the changes ride along for as long as they apply.
//
// The way out is never served changed: nano.html and this file come as the host has them, any
// address with ?bare comes as the host has it, and "off" in the store turns all of it off.
const STORE = 'nano', KEY = '/~nano/changes';
const ROOT = new URL(self.registration.scope).pathname;
const NEVER = new Set(['nano.html', 'sw.js']);

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));

async function kept() {
  try { const r = await (await caches.open(STORE)).match(KEY); return r ? await r.json() : {}; } catch { return {}; }
}
// The file an address is answered with (as serve.mjs and GitHub Pages do it).
function fileOf(pathname) {
  const p = decodeURIComponent(pathname.slice(ROOT.length));
  if (p === '' || p.endsWith('/')) return p + 'index.html';
  return /\.[a-z0-9]+$/i.test(p) ? p : '404.html';
}
// The text with the changes that fit applied in order.
function over(text, changes) {
  for (const c of changes) if (c.find && text.split(c.find).length === 2) text = text.replace(c.find, () => c.replace);
  return text;
}

self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin || !url.pathname.startsWith(ROOT)) return;
  if (url.searchParams.has('bare')) return;
  const file = fileOf(url.pathname);
  if (NEVER.has(file) || !/\.(html|js|mjs|css)$/.test(file)) return;
  e.respondWith((async () => {
    const all = await kept(), changes = all.off ? null : all.files?.[file];
    if (!changes?.length) return fetch(e.request);
    // (a page opened with ?bare gets its scripts as the host has them too)
    const client = e.clientId ? await self.clients.get(e.clientId) : null;
    if (client && new URL(client.url).searchParams.has('bare')) return fetch(e.request);
    const res = await fetch(e.request);
    const text = over(await res.text(), changes);
    return new Response(text, { status: res.status, headers: { 'content-type': res.headers.get('content-type') || 'text/plain', 'cache-control': 'no-store', 'x-nano': 'changed' } });
  })());
});
