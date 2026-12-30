/* Copia la app de la raíz del repo a dist/ en modo compartido (con usuarios y base de datos). */
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync, rmSync, copyFileSync } from 'node:fs';

const here = new URL('.', import.meta.url);
const root = new URL('../', here), dist = new URL('dist/', here);
rmSync(dist, { recursive: true, force: true });
mkdirSync(dist);
for (const f of ['app.js', 'styles.css', 'sync.js']) copyFileSync(new URL(f, root), new URL(f, dist));

const src = readFileSync(new URL('index.html', root), 'utf8');
const html = src
  .replace('<html lang="es">', '<html lang="es" data-mode="shared">')
  .replace('<script src="app.js"></script>', '<script src="sync.js"></script>\n  <script src="app.js"></script>');
if (!html.includes('data-mode="shared"') || !html.includes('sync.js')) throw new Error('index.html cambió: revisa build.mjs');
writeFileSync(new URL('index.html', dist), html);

const hashes = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)]
  .map((m) => `'sha256-${createHash('sha256').update(m[1]).digest('base64')}'`).join(' ');
writeFileSync(new URL('_headers', dist), `/*
  Content-Security-Policy: default-src 'self'; script-src 'self' ${hashes}; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'
  X-Content-Type-Options: nosniff
  Referrer-Policy: no-referrer
  X-Robots-Tag: noindex
  Strict-Transport-Security: max-age=31536000
  Cache-Control: no-cache
`);
console.log('dist listo');
