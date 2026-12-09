#!/usr/bin/env node
// A static server for working on the page locally. It behaves like GitHub Pages:
// files are served as they are, and any other address gets 404.html.
import http from 'node:http';
import fs from 'node:fs/promises';
import { watch } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));
const port = Number(process.argv[2]) || 4173;
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.md': 'text/plain; charset=utf-8' };

// Hot reloading: open pages hold a connection to /~reload and are told when a file of the
// page changes, so they can load themselves again. (A static host has no such address; the
// page only asks for it when served from this machine.)
const watchers = new Set();
let pending = null;
const changed = name => {
  if (!name || !/(\.(html|js|css)|sign\.mjs|reading\.mjs|event\.mjs|hold\.mjs|nip44\.mjs)$/.test(name) || name.includes('node_modules')) return;
  clearTimeout(pending);
  pending = setTimeout(() => { for (const res of watchers) res.write(`data: ${name}\n\n`); }, 120); // let a save settle
};
for (const dir of ['.', 'trace']) {
  try { watch(path.join(root, dir), (_, name) => changed(name && path.join(dir, String(name)))); } catch {}
}

http.createServer(async (req, res) => {
  const pathname = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (pathname === '/~reload') {
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
    res.write('retry: 1000\n\n');
    watchers.add(res);
    req.on('close', () => watchers.delete(res));
    return;
  }
  let file = path.join(root, pathname.endsWith('/') ? pathname + 'index.html' : pathname);
  let status = 200;
  const inside = file.startsWith(root + path.sep) && !file.includes(`${path.sep}node_modules${path.sep}`) && !path.basename(file).startsWith('.');
  const exists = inside && (await fs.stat(file).then(st => st.isFile(), () => false));
  if (!exists) { file = path.join(root, '404.html'); status = 404; }
  res.writeHead(status, { 'content-type': types[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' });
  res.end(await fs.readFile(file));
}).listen(port, '127.0.0.1', () => console.log(`dialogue at http://127.0.0.1:${port}/`));
