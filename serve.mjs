#!/usr/bin/env node
// A static server for working on the page locally. It behaves like GitHub Pages:
// files are served as they are, and any other address gets 404.html.
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));
const port = Number(process.argv[2]) || 4173;
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.md': 'text/plain; charset=utf-8' };

http.createServer(async (req, res) => {
  const pathname = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  let file = path.join(root, pathname.endsWith('/') ? pathname + 'index.html' : pathname);
  let status = 200;
  const inside = file.startsWith(root + path.sep) && !file.includes(`${path.sep}node_modules${path.sep}`) && !path.basename(file).startsWith('.');
  const exists = inside && (await fs.stat(file).then(st => st.isFile(), () => false));
  if (!exists) { file = path.join(root, '404.html'); status = 404; }
  res.writeHead(status, { 'content-type': types[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' });
  res.end(await fs.readFile(file));
}).listen(port, '127.0.0.1', () => console.log(`dialogue at http://127.0.0.1:${port}/`));
